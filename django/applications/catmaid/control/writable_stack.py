# -*- coding: utf-8 -*-
"""Writable stacks are user owned N5 datasets that are linked to a reference
stack. Users paint labels into them with the painting tool. Clients read
blocks through `serve_writable_stack_file()` and send changed blocks to
`write_blocks()`, which updates all scale levels.

Each block has a state identifier: the ETag of its file, a hash of its
content. Writes have to provide the state identifiers of the blocks they are
based on and fail if a block changed in the meantime.
"""

import datetime
import fcntl
import hashlib
import itertools
import json
import logging
import math
import os
import re
import secrets
import shutil
import struct
import time
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Set, Tuple

import numpy as np

from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache
from django.db import connection, transaction
from django.http import HttpRequest, HttpResponse, JsonResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator

from celery import shared_task

from rest_framework.decorators import api_view
from rest_framework.views import APIView

from catmaid.consumers import msg_user
from catmaid.control.authentication import (check_user_role,
        requires_user_role, PermissionError)
from catmaid.control.common import ConfigurationError, get_request_list
from catmaid.models import (Project, Stack, StackMirror, UserRole,
        WritableStack, WritableStackShare)
from catmaid.state import StateMatchingError


logger = logging.getLogger(__name__)

n5_writing_enabled = True
try:
    import pyn5
except ImportError:
    n5_writing_enabled = False
    logger.info('CATMAID was unable to find the pyn5 library, which is an '
                'optional dependency. Writable stacks will therefore be disabled.')


# Volume types and the data types they allow, the first one is the default.
# Label volumes use labels of the label space of their stack (see
# catmaid.control.label_space), raw volumes (e.g. sensor data) are painted
# with values from their own list of labels.
VOLUME_TYPES = {
    'label': ('uint32', 'uint64'),
    'raw': ('uint8', 'uint16', 'float32'),
}
DEFAULT_VOLUME_TYPE = 'label'
# Data types that can be painted
SUPPORTED_DTYPES = ('uint8', 'uint16', 'uint32', 'uint64', 'float32')
DEFAULT_DTYPE = 'uint32'
DEFAULT_BLOCK_SIZE = [256, 256, 1]
DEFAULT_DATASET = 'volumes/main'
DEFAULT_COMPRESSION = {'type': 'gzip', 'level': -1}
# Labels that new writable stacks start with, colors from Sasha Trubetskoy's
# list of distinct colors.
DEFAULT_LABEL_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
                        '#42d4f4', '#f032e6', '#bfef45']

# Big endian numpy types for N5 data types
N5_DTYPES = {
    'uint8': '>u1', 'uint16': '>u2', 'uint32': '>u4', 'uint64': '>u8',
    'int8': '>i1', 'int16': '>i2', 'int32': '>i4', 'int64': '>i8',
    'float32': '>f4', 'float64': '>f8',
}

# Namespace of the PostgreSQL advisory locks that serialize block writes of
# a writable stack: the first characters of "N5", 0x4e35.
ADVISORY_LOCK_NAMESPACE = 0x4e35

# The maximum number of blocks a single write request can contain
MAX_BLOCKS_PER_WRITE = 64

# Default of the setting WRITABLE_STACK_BLOCK_THREADS, the number of threads
# that read and compress the blocks of a write in parallel.
DEFAULT_BLOCK_THREADS = 4

# Writable stacks that are created from volumes in the background (see
# catmaid.control.painting_volumes) have this "status" in their metadata until
# they are complete. Their data can't be changed until then.
STATUS_RASTERIZING = 'rasterizing'

# Coarser scale levels are updated by a Celery task after a save, if this isn't
# disabled with the setting WRITABLE_STACK_BACKGROUND_SCALE_LEVELS. The task
# starts after a delay (in seconds), so that it can combine multiple saves.
BACKGROUND_UPDATE_DELAY = 1
# If a scheduled task makes no progress for this many seconds (e.g. because no
# Celery worker is running), the next save updates all scale levels itself.
BACKGROUND_UPDATE_TIMEOUT = 60
# How long (in seconds) clients can save changes that are based on a block
# version from before a background update, and how many versions are kept.
SUPERSEDED_STATE_TIMEOUT = 600
MAX_SUPERSEDED_STATES = 100

# A block of a scale level: (level, x, y, z)
BlockKey = Tuple[int, int, int, int]
# A voxel region: first voxel and end (exclusive)
Region = Tuple[np.ndarray, np.ndarray]


def block_key(level: int, grid_position) -> BlockKey:
    x, y, z = [int(c) for c in grid_position]
    return (int(level), x, y, z)


class BlockStateMatchingError(StateMatchingError):
    """Some blocks of a write request changed since the client read them.
    Nothing has been written. The `meta` field lists the stale blocks with
    their current state identifiers.
    """
    status_code = 409

    def __init__(self, message, stale_blocks):
        super().__init__(message, stale_blocks)
        self.meta = {'stale_blocks': stale_blocks}


def get_writable_stack_path(stack_path) -> str:
    return os.path.join(settings.MEDIA_ROOT,
                        settings.MEDIA_WRITABLE_STACK_SUBDIRECTORY,
                        stack_path)


def make_etag(data: bytes) -> str:
    """The state identifier of a block (or any other file) is a hash of its
    content, so that it changes with every write.
    """
    return '"{}"'.format(hashlib.blake2b(data, digest_size=16).hexdigest())


def normalize_etag(etag: Optional[str]) -> Optional[str]:
    """Compare ETags independent of weak markers, which e.g. compressing
    middleware adds. An empty state identifier means the block doesn't exist.
    """
    if not etag:
        return None
    if etag.startswith('W/'):
        etag = etag[2:]
    return etag


def read_locked(path: str) -> Optional[bytes]:
    """Read a file with a shared lock, so that a block isn't read while
    rust-n5 writes it (which takes an exclusive lock). Return None if the file
    doesn't exist.
    """
    try:
        with open(path, 'rb') as f:
            fcntl.flock(f, fcntl.LOCK_SH)
            try:
                return f.read()
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)
    except (FileNotFoundError, IsADirectoryError, NotADirectoryError):
        return None


def write_locked(path: str, data: bytes) -> None:
    """Replace the content of a file while holding an exclusive lock, like
    rust-n5 does it. This is the counterpart of read_locked().
    """
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o666)
    with open(fd, 'r+b') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            # Truncate only with the lock, not when opening the file.
            f.truncate(0)
            f.write(data)
            f.flush()
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def encode_n5_block(block: np.ndarray, dtype: str, compression: Dict[str, Any]) -> bytes:
    """Encode an array whose axes are the N5 dimensions (x, y, z) in the N5
    block format, the counterpart of decode_n5_block().
    """
    header = struct.pack(f'>HH{block.ndim}I', 0, block.ndim, *block.shape)
    # N5 stores the first dimension fastest.
    payload = block.astype(np.dtype(N5_DTYPES[dtype])).tobytes(order='F')
    compression_type = compression.get('type', 'raw')
    if compression_type == 'gzip':
        # Window bits: 15 for a zlib header, +16 for a gzip header.
        compressor = zlib.compressobj(compression.get('level', -1), zlib.DEFLATED,
                                      15 if compression.get('useZlib') else 31)
        payload = compressor.compress(payload) + compressor.flush()
    elif compression_type != 'raw':
        raise ValueError(f'Unsupported N5 compression: {compression_type}')
    return header + payload


def decode_n5_block(data: bytes, dtype: str, compression: Dict[str, Any],
                    max_num_elements: int) -> np.ndarray:
    """Decode a block in the N5 block format (header and compressed data, like
    n5-wasm encodes it) into an array whose axes are the N5 dimensions (x, y,
    z). Only default mode blocks are supported.
    """
    if len(data) < 4:
        raise ValueError('Block data is too short')
    mode, ndim = struct.unpack_from('>HH', data, 0)
    if mode != 0:
        raise ValueError(f'Unsupported N5 block mode: {mode}')
    if ndim != 3:
        raise ValueError(f'Expected three-dimensional block, got {ndim} dimensions')
    size = struct.unpack_from(f'>{ndim}I', data, 4)
    num_elements = math.prod(size)
    if num_elements > max_num_elements:
        raise ValueError(f'Block size {size} is larger than the dataset block size')

    np_dtype = np.dtype(N5_DTYPES[dtype])
    expected_length = num_elements * np_dtype.itemsize
    payload = data[4 + 4 * ndim:]
    compression_type = compression.get('type', 'raw')
    if compression_type == 'gzip':
        # Accept gzip and zlib streams, but don't decompress more data than a
        # block can have.
        decompressor = zlib.decompressobj(47)
        payload = decompressor.decompress(payload, expected_length + 1)
    elif compression_type != 'raw':
        raise ValueError(f'Unsupported N5 compression: {compression_type}')
    if len(payload) != expected_length:
        raise ValueError(f'Expected {expected_length} bytes of block data, '
                         f'got {len(payload)}')

    # N5 stores the first dimension fastest, i.e. the reversed shape in C
    # order. The result keeps this memory layout (Fortran order).
    return np.frombuffer(payload, dtype=np_dtype).reshape(size[::-1]) \
            .transpose().astype(np_dtype.newbyteorder('='))


def label_mode(values: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """For each row, return the most frequent of its valid values. Ties are
    broken in favor of non-zero (non-background) labels and then the smaller
    label. The front-end (CATMAID.PaintingLayer.labelMode) uses the same
    rules, so that both compute the same downsampled data.
    """
    n_rows, n_cols = values.shape
    counts = np.empty((n_rows, n_cols), dtype=np.int64)
    for j in range(n_cols):
        counts[:, j] = ((values == values[:, j:j+1]) & valid).sum(axis=1)
    counts[~valid] = -1

    best = values[:, 0].copy()
    best_count = counts[:, 0].copy()
    for j in range(1, n_cols):
        v = values[:, j]
        c = counts[:, j]
        v_nonzero = v != 0
        best_nonzero = best != 0
        better = (c > best_count) | ((c == best_count) & (
            (v_nonzero & ~best_nonzero) |
            ((v_nonzero == best_nonzero) & (v < best))))
        best[better] = v[better]
        best_count[better] = c[better]
    return best


class PendingUpdates:
    """Regions of a writable stack from which its coarser scale levels still
    have to be updated. They are stored as file in the folder of the N5
    container and not in the database, so that they can be written right before
    the blocks they are about: doing an update twice does no harm, forgetting
    one does. The file may only be changed while the writable stack is locked.
    """
    FILE_NAME = 'pending_scale_levels.json'

    def __init__(self, root: str):
        self.path = os.path.join(root, self.FILE_NAME)
        data = read_locked(self.path)
        self._exists = data is not None
        state = json.loads(data) if data else {}
        # The changed region of each block, in voxels of its scale level
        self.regions: Dict[BlockKey, Region] = {
            block_key(key[0], key[1:]): (np.array(lo, dtype=np.int64),
                                         np.array(hi, dtype=np.int64))
            for key, lo, hi in state.get('regions', [])}
        # When the task was scheduled or made progress the last time
        self.task_time: Optional[float] = state.get('task_time')
        # Former state identifiers (with the time of the change) of blocks that
        # were only changed by updates from finer scale levels since then. An
        # empty identifier means the block didn't exist.
        self.superseded: Dict[BlockKey, List[Tuple[str, float]]] = {}
        oldest = time.time() - SUPERSEDED_STATE_TIMEOUT
        for key, states in state.get('superseded', []):
            recent = [(etag, t) for etag, t in states if t > oldest]
            if recent:
                self.superseded[block_key(key[0], key[1:])] = recent[-MAX_SUPERSEDED_STATES:]

    def add(self, level: int, block_size: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> None:
        """Add a region of a scale level that lies within a single block."""
        key = block_key(level, lo // block_size)
        if key in self.regions:
            old_lo, old_hi = self.regions[key]
            lo, hi = np.minimum(lo, old_lo), np.maximum(hi, old_hi)
        self.regions[key] = (lo, hi)

    def is_overdue(self) -> bool:
        """Whether there are updates that no task seems to work on."""
        return bool(self.regions) and (self.task_time is None or
                abs(time.time() - self.task_time) > BACKGROUND_UPDATE_TIMEOUT)

    def is_superseded(self, key: BlockKey, etag: Optional[str]) -> bool:
        """Whether a block changed from this state to its current one only by
        updates from finer scale levels.
        """
        return any((etag or '') == e for e, _ in self.superseded.get(key, []))

    def save(self) -> None:
        if not self.regions:
            self.task_time = None
        if not self.regions and not self.superseded:
            if self._exists:
                os.remove(self.path)
                self._exists = False
            return
        write_locked(self.path, json.dumps({
            'regions': [[key, lo.tolist(), hi.tolist()]
                        for key, (lo, hi) in self.regions.items()],
            'task_time': self.task_time,
            'superseded': list(self.superseded.items()),
        }).encode('utf-8'))
        self._exists = True


class ScaleLevel:

    def __init__(self, index, path, attributes, factors):
        self.index = index
        self.path = path
        self.dims = np.array(attributes['dimensions'], dtype=np.int64)
        self.block_size = np.array(attributes['blockSize'], dtype=np.int64)
        self.dtype = attributes['dataType'].lower()
        self.compression = attributes.get('compression', {'type': 'raw'})
        # Absolute downsampling factors relative to scale level zero
        self.factors = np.array(factors, dtype=np.int64)

    def num_blocks(self) -> np.ndarray:
        return -(-self.dims // self.block_size)


class LabelVolume:
    """Block-wise access to all scale levels of the N5 dataset of a writable
    stack. Blocks are kept in memory in the N5 memory layout (Fortran order).
    Changed blocks are only written by `flush()`. Blocks are read and encoded
    by multiple threads (zlib and NumPy release the GIL for most of it).
    """

    def __init__(self, root: str, dataset: str):
        self.root = root
        self.dataset = dataset
        self.levels: List[ScaleLevel] = []

        root_attributes = self._read_json(os.path.join(root, 'attributes.json')) or {}
        root_factors = root_attributes.get('downsamplingFactors') or []
        for n in itertools.count():
            path = f'{dataset}/s{n}' if dataset else f's{n}'
            attributes = self._read_json(os.path.join(root, path, 'attributes.json'))
            if attributes is None:
                break
            factors = attributes.get('downsamplingFactors')
            if factors is None:
                factors = root_factors[n] if n < len(root_factors) else [2**n, 2**n, 1]
            self.levels.append(ScaleLevel(n, path, attributes, factors))
        if not self.levels:
            raise ValueError(f'No scale levels found in dataset {dataset}')

        self.n_threads = max(1, int(getattr(settings, 'WRITABLE_STACK_BLOCK_THREADS',
                                            DEFAULT_BLOCK_THREADS)))
        self._blocks: Dict[BlockKey, np.ndarray] = {}
        self._dirty: Set[BlockKey] = set()
        # Changed blocks that were only updated from finer scale levels
        self._derived: Set[BlockKey] = set()
        # State identifiers of the blocks written by `flush()`
        self._written_etags: Dict[BlockKey, str] = {}

    @staticmethod
    def _read_json(path):
        data = read_locked(path)
        return None if data is None else json.loads(data)

    def _map(self, func: Callable, items: List[Any]) -> List[Any]:
        """Call a function for each item, in parallel if there are multiple.
        The threads only live as long as this call, so nothing is shared
        between forked server processes.
        """
        n_threads = min(self.n_threads, len(items))
        if n_threads <= 1:
            return [func(item) for item in items]
        with ThreadPoolExecutor(n_threads) as executor:
            return list(executor.map(func, items))

    def block_path(self, level: int, grid_position) -> str:
        return os.path.join(self.root, self.levels[level].path,
                            *[str(int(c)) for c in grid_position])

    def block_etag(self, level: int, grid_position) -> Optional[str]:
        etag = self._written_etags.get(block_key(level, grid_position))
        if etag is not None:
            return etag
        data = read_locked(self.block_path(level, grid_position))
        return None if data is None else make_etag(data)

    def is_valid_block(self, level: int, grid_position) -> bool:
        if level < 0 or level >= len(self.levels) or len(grid_position) != 3:
            return False
        pos = np.array(grid_position, dtype=np.int64)
        return bool(np.all(pos >= 0) and np.all(pos < self.levels[level].num_blocks()))

    def _block_region(self, level: int, grid_position) -> Tuple[np.ndarray, np.ndarray]:
        """Offset and size of a block, clipped to the dataset dimensions."""
        lvl = self.levels[level]
        offset = np.array(grid_position, dtype=np.int64) * lvl.block_size
        size = np.minimum(lvl.block_size, lvl.dims - offset)
        return offset, size

    def _read_block(self, key: BlockKey) -> np.ndarray:
        level, grid_position = key[0], key[1:]
        lvl = self.levels[level]
        block_size = tuple(lvl.block_size.tolist())
        _, size = self._block_region(level, grid_position)
        data = read_locked(self.block_path(level, grid_position))
        stored = None if data is None else decode_n5_block(data, lvl.dtype,
                lvl.compression, math.prod(block_size))
        if stored is not None and stored.shape == block_size and \
                np.array_equal(size, lvl.block_size):
            return stored
        block = np.zeros(block_size, dtype=np.dtype(lvl.dtype), order='F')
        if stored is not None:
            region = tuple(slice(0, min(a, int(b))) for a, b in zip(stored.shape, size))
            block[region] = stored[region]
        return block

    def load_blocks(self, keys: Iterable[BlockKey]) -> None:
        """Read blocks into memory that aren't there yet, in parallel."""
        missing = [key for key in dict.fromkeys(keys) if key not in self._blocks]
        for key, block in zip(missing, self._map(self._read_block, missing)):
            self._blocks[key] = block

    def block(self, level: int, grid_position) -> np.ndarray:
        """A full size block (x, y, z), zero padded beyond the dataset
        dimensions. Missing blocks are all zero.
        """
        key = block_key(level, grid_position)
        self.load_blocks([key])
        return self._blocks[key]

    def written_blocks(self, level: int) -> np.ndarray:
        """Grid positions (N x 3) of the blocks of a scale level that have been
        written. All other blocks are background.
        """
        base = os.path.join(self.root, self.levels[level].path)
        positions = []
        for x_entry in os.scandir(base):
            if not (x_entry.is_dir() and x_entry.name.isdigit()):
                continue
            for y_entry in os.scandir(x_entry.path):
                if not (y_entry.is_dir() and y_entry.name.isdigit()):
                    continue
                for z_entry in os.scandir(y_entry.path):
                    if z_entry.is_file() and z_entry.name.isdigit():
                        positions.append((int(x_entry.name), int(y_entry.name),
                                          int(z_entry.name)))
        return np.array(positions, dtype=np.int64).reshape(-1, 3)

    def nearest_labeled_voxel(self, point, resolution,
                              level: int = 0) -> Optional[Tuple[List[int], Any]]:
        """The non-background voxel (x, y, z) of a scale level that is closest
        to a point in voxel coordinates of this level, together with its label.
        Distances are physical, i.e. scaled by the resolution (x, y, z) of the
        level. Returns None if no voxel is labeled.
        """
        lvl = self.levels[level]
        point = np.array(point, dtype=np.float64)
        resolution = np.array(resolution, dtype=np.float64)
        blocks = self.written_blocks(level)
        if len(blocks) == 0:
            return None

        # Search blocks by their smallest possible distance to the point.
        block_min = blocks * lvl.block_size
        block_max = np.minimum(block_min + lvl.block_size, lvl.dims) - 1
        offsets = (np.clip(point, block_min, block_max) - point) * resolution
        block_distances = (offsets ** 2).sum(axis=1)
        order = np.argsort(block_distances, kind='stable')

        best = None
        best_distance = np.inf
        max_num_elements = int(np.prod(lvl.block_size))
        for i in order:
            if block_distances[i] >= best_distance:
                break
            data = read_locked(self.block_path(level, blocks[i]))
            if data is None:
                continue
            block = decode_n5_block(data, lvl.dtype, lvl.compression, max_num_elements)
            local = np.argwhere(block != 0)
            if len(local) == 0:
                # E.g. erased again
                continue
            coords = local + block_min[i]
            distances = (((coords - point) * resolution) ** 2).sum(axis=1)
            j = int(np.argmin(distances))
            if distances[j] < best_distance:
                best_distance = distances[j]
                best = (coords[j].tolist(), block[tuple(local[j])].item())
        return best

    def get_voxels(self, level: int, coords: np.ndarray) -> np.ndarray:
        """Values at voxel coordinates (N x 3) within the dataset."""
        lvl = self.levels[level]
        values = np.zeros(len(coords), dtype=np.dtype(lvl.dtype))
        if len(coords) == 0:
            return values
        block_coords = coords // lvl.block_size
        unique_blocks, inverse = np.unique(block_coords, axis=0, return_inverse=True)
        inverse = inverse.reshape(-1)
        self.load_blocks(block_key(level, p) for p in unique_blocks)
        for i, grid_position in enumerate(unique_blocks):
            selection = inverse == i
            local = coords[selection] - grid_position * lvl.block_size
            block = self.block(level, grid_position)
            values[selection] = block[local[:, 0], local[:, 1], local[:, 2]]
        return values

    def set_voxels(self, level: int, coords: np.ndarray, values: np.ndarray):
        """Set values at voxel coordinates (N x 3) within the dataset."""
        if len(coords) == 0:
            return
        lvl = self.levels[level]
        block_coords = coords // lvl.block_size
        unique_blocks, inverse = np.unique(block_coords, axis=0, return_inverse=True)
        inverse = inverse.reshape(-1)
        self.load_blocks(block_key(level, p) for p in unique_blocks)
        for i, grid_position in enumerate(unique_blocks):
            selection = inverse == i
            local = coords[selection] - grid_position * lvl.block_size
            block = self.block(level, grid_position)
            block[local[:, 0], local[:, 1], local[:, 2]] = values[selection]
            self._dirty.add(block_key(level, grid_position))

    def apply_masked_block(self, level: int, grid_position, data: np.ndarray,
                           mask: np.ndarray, start=(0, 0, 0)) -> Tuple[np.ndarray, np.ndarray]:
        """Set the voxels of a block where mask is non-zero to the values in
        data. Both have the same size and cover the region of the block that
        begins at the block voxel `start`. Return the coordinates and values
        of voxels whose value changed.
        """
        block = self.block(level, grid_position)
        offset, size = self._block_region(level, grid_position)
        lo = np.array(start, dtype=np.int64)
        # Ignore voxels beyond the dataset dimensions
        extent = np.maximum(np.minimum(lo + data.shape, size) - lo, 0)
        inside = tuple(slice(0, n) for n in extent)
        data, mask = data[inside], mask[inside]
        region = block[tuple(slice(a, a + n) for a, n in zip(lo, extent))]
        changed = (mask != 0) & (region != data)
        local = np.argwhere(changed)
        values = data[changed].astype(block.dtype)
        if len(local):
            region[changed] = values
            self._dirty.add(block_key(level, grid_position))
        return local + lo + offset, values

    def set_block(self, level: int, grid_position, data: np.ndarray):
        """Replace a whole block (full size, values beyond the dataset
        dimensions are ignored). Other scale levels aren't updated.
        """
        lvl = self.levels[level]
        if not np.array_equal(data.shape, lvl.block_size):
            raise ValueError(f'Blocks need to have the size {lvl.block_size.tolist()}')
        key = block_key(level, grid_position)
        self._blocks[key] = data.astype(np.dtype(lvl.dtype), copy=False)
        self._dirty.add(key)

    def _clip(self, level: int, coords: np.ndarray, values: np.ndarray):
        inside = np.all((coords >= 0) & (coords < self.levels[level].dims), axis=1)
        return coords[inside], values[inside]

    def _ratio(self, coarse: int, fine: int) -> np.ndarray:
        """Integer downsampling factors between two scale levels."""
        a = self.levels[coarse].factors
        b = self.levels[fine].factors
        if np.any(a % b != 0):
            raise ValueError(f'Downsampling factors of scale level {coarse} '
                             f'aren\'t multiples of the ones of scale level {fine}')
        return a // b

    def propagate(self, level: int, coords: np.ndarray, values: np.ndarray,
                  update_coarser: bool = True):
        """Update all other scale levels after voxels of a scale level have
        changed. Finer levels get the new value in the whole region of each
        changed voxel. Coarser levels are recomputed with label_mode() from
        the next finer level, one level after the other. If `update_coarser`
        is false, they are left to update_next_level().
        """
        if len(coords) == 0:
            return

        for fine in range(level - 1, -1, -1):
            ratio = self._ratio(level, fine)
            offsets = np.stack(np.meshgrid(*[np.arange(r) for r in ratio],
                                           indexing='ij'), axis=-1).reshape(-1, 3)
            fine_coords = (coords[:, None, :] * ratio + offsets[None, :, :]).reshape(-1, 3)
            fine_values = np.repeat(values, len(offsets))
            self.set_voxels(fine, *self._clip(fine, fine_coords, fine_values))

        if not update_coarser:
            return

        changed = coords
        loaded_until = level
        for coarse in range(level + 1, len(self.levels)):
            if coarse > loaded_until:
                # Each level depends on the one before, but the blocks can
                # be read ahead: as many levels as there are threads.
                loaded_until = min(coarse + self.n_threads, len(self.levels)) - 1
                self._load_coarser_blocks(coarse - 1, changed, loaded_until)
            ratio = self._ratio(coarse, coarse - 1)
            coarse_coords = np.unique(changed // ratio, axis=0)
            coarse_coords, _ = self._clip(coarse, coarse_coords, coarse_coords[:, 0])
            if len(coarse_coords) == 0:
                break
            offsets = np.stack(np.meshgrid(*[np.arange(r) for r in ratio],
                                           indexing='ij'), axis=-1).reshape(-1, 3)
            group = (coarse_coords[:, None, :] * ratio + offsets[None, :, :]).reshape(-1, 3)
            valid = np.all(group < self.levels[coarse - 1].dims, axis=1)
            group_values = np.zeros(len(group), dtype=np.dtype(self.levels[coarse - 1].dtype))
            group_values[valid] = self.get_voxels(coarse - 1, group[valid])
            new_values = label_mode(group_values.reshape(len(coarse_coords), -1),
                                    valid.reshape(len(coarse_coords), -1))
            old_values = self.get_voxels(coarse, coarse_coords)
            differs = new_values != old_values
            if not np.any(differs):
                break
            changed = coarse_coords[differs]
            self.set_voxels(coarse, changed, new_values[differs])

    def region_blocks(self, level: int, lo: np.ndarray,
                      hi: np.ndarray) -> Iterator[Tuple[BlockKey, Region]]:
        """The blocks of a scale level that intersect the voxel region [lo, hi),
        each with the part of the region in it.
        """
        block_size = self.levels[level].block_size
        first = lo // block_size
        last = -(-hi // block_size)
        for position in itertools.product(*[range(a, b) for a, b in zip(first, last)]):
            block_lo = np.array(position, dtype=np.int64) * block_size
            yield block_key(level, position), \
                    (np.maximum(lo, block_lo), np.minimum(hi, block_lo + block_size))

    def _block_view(self, key: BlockKey, lo: np.ndarray, hi: np.ndarray) -> np.ndarray:
        """The voxels [lo, hi) of a scale level, which are all in this block."""
        offset = np.array(key[1:], dtype=np.int64) * self.levels[key[0]].block_size
        return self.block(key[0], key[1:])[
                tuple(slice(a, b) for a, b in zip(lo - offset, hi - offset))]

    def read_region(self, level: int, offset: np.ndarray, size: np.ndarray) -> np.ndarray:
        """The voxels of a region of a scale level, zero outside of the dataset."""
        lvl = self.levels[level]
        result = np.zeros(size, dtype=np.dtype(lvl.dtype))
        end = np.minimum(offset + size, lvl.dims)
        if np.any(end <= offset):
            return result
        blocks = list(self.region_blocks(level, offset, end))
        self.load_blocks(key for key, _ in blocks)
        for key, (lo, hi) in blocks:
            result[tuple(slice(a, b) for a, b in zip(lo - offset, hi - offset))] = \
                    self._block_view(key, lo, hi)
        return result

    def downsampled_region(self, level: int, offset: np.ndarray,
                           size: np.ndarray) -> np.ndarray:
        """Compute a region of a scale level (within its dimensions) from the
        next finer level with label_mode().
        """
        ratio = self._ratio(level, level - 1)
        fine_offset = offset * ratio
        fine = self.read_region(level - 1, fine_offset, size * ratio)
        if not np.any(fine):
            return np.zeros(size, dtype=fine.dtype)
        inside = [np.arange(n) + o < d for n, o, d in
                  zip(fine.shape, fine_offset, self.levels[level - 1].dims)]
        valid = inside[0][:, None, None] & inside[1][None, :, None] & \
                inside[2][None, None, :]

        def groups(a):
            return a.reshape(size[0], ratio[0], size[1], ratio[1], size[2], ratio[2]) \
                    .transpose(0, 2, 4, 1, 3, 5).reshape(-1, int(np.prod(ratio)))

        # Most groups have only one value, the others need label_mode().
        fine_groups, valid_groups = groups(fine), groups(valid)
        values = fine_groups[:, 0].copy()
        mixed = np.any(fine_groups != fine_groups[:, :1], axis=1) | \
                ~np.all(valid_groups, axis=1)
        if np.any(mixed):
            values[mixed] = label_mode(fine_groups[mixed], valid_groups[mixed])
        return values.reshape(size)

    def update_next_level(self, pending: PendingUpdates) -> None:
        """Take the pending regions of the finest scale level that has any and
        update the next coarser level from them. The regions that change there
        become pending instead, for the level after that.
        """
        level = min(key[0] for key in pending.regions)
        regions = [pending.regions.pop(key) for key in list(pending.regions)
                   if key[0] == level]
        coarse = level + 1
        if coarse >= len(self.levels):
            return
        lvl = self.levels[coarse]
        ratio = self._ratio(coarse, level)

        # Multiple finer blocks can change the same block.
        targets: Dict[BlockKey, Region] = {}
        for lo, hi in regions:
            coarse_lo, coarse_hi = lo // ratio, np.minimum(-(-hi // ratio), lvl.dims)
            if np.any(coarse_hi <= coarse_lo):
                continue
            for key, (a, b) in self.region_blocks(coarse, coarse_lo, coarse_hi):
                if key in targets:
                    a = np.minimum(a, targets[key][0])
                    b = np.maximum(b, targets[key][1])
                targets[key] = (a, b)

        # Read all needed blocks in parallel.
        keys = list(targets.keys())
        for lo, hi in targets.values():
            fine_hi = np.minimum(hi * ratio, self.levels[level].dims)
            keys.extend(key for key, _ in self.region_blocks(level, lo * ratio, fine_hi))
        self.load_blocks(keys)

        for key, (lo, hi) in targets.items():
            values = self.downsampled_region(coarse, lo, hi - lo)
            region = self._block_view(key, lo, hi)
            differs = region != values
            local = np.argwhere(differs)
            if len(local) == 0:
                continue
            region[differs] = values[differs]
            if key not in self._dirty:
                self._derived.add(key)
            self._dirty.add(key)
            pending.add(coarse, lvl.block_size, lo + local.min(axis=0),
                        lo + local.max(axis=0) + 1)

    def flush_updates(self, pending: PendingUpdates) -> List[Tuple[int, List[int]]]:
        """Write all changed blocks like flush() and save the pending updates.
        They keep the former state identifiers of blocks that were only updated
        from finer scale levels.
        """
        now = time.time()
        for key in self._dirty:
            if key in self._derived:
                pending.superseded.setdefault(key, []).append(
                        (self.block_etag(key[0], key[1:]) or '', now))
            else:
                pending.superseded.pop(key, None)
        written = self.flush()
        pending.save()
        return written

    def _load_coarser_blocks(self, level: int, coords: np.ndarray, last_level: int):
        """Load the blocks of all scale levels after `level`, up to and with
        `last_level`, that contain the passed in voxels of `level`.
        """
        keys: List[BlockKey] = []
        for coarse in range(level + 1, last_level + 1):
            coords = np.unique(coords // self._ratio(coarse, coarse - 1), axis=0)
            coords, _ = self._clip(coarse, coords, coords[:, 0])
            blocks = np.unique(coords // self.levels[coarse].block_size, axis=0)
            keys.extend(block_key(coarse, p) for p in blocks)
        self.load_blocks(keys)

    def clear_cache(self):
        """Forget cached blocks without unwritten changes, e.g. to limit the
        memory use.
        """
        for key in list(self._blocks.keys()):
            if key not in self._dirty:
                del self._blocks[key]

    def replace_label(self, source: int, target: int,
                      batch_size: int = 64) -> Tuple[int, List[Tuple[int, List[int]]]]:
        """Replace a label on scale level zero with another one and update all
        other scale levels, like painting would. Changed blocks are written
        after each batch of scale level zero blocks. Returns the number of
        changed scale level zero voxels and the written blocks.
        """
        n_changed = 0
        written = []
        blocks = self.written_blocks(0)
        for start in range(0, len(blocks), batch_size):
            for grid_position in blocks[start:start + batch_size]:
                offset, size = self._block_region(0, grid_position)
                block = self.block(0, grid_position)
                source_value = np.array(source, dtype=block.dtype)
                local = np.argwhere(block[:size[0], :size[1], :size[2]] == source_value)
                if len(local) == 0:
                    continue
                coords = local + offset
                values = np.full(len(coords), target, dtype=block.dtype)
                self.set_voxels(0, coords, values)
                self.propagate(0, coords, values)
                n_changed += len(coords)
            written.extend(self.flush())
            self.clear_cache()
        return n_changed, written

    def flush(self) -> List[Tuple[int, List[int]]]:
        """Write all changed blocks and return their keys. Nothing is written
        if a block can't be encoded.
        """
        keys = sorted(self._dirty)
        for key, data in zip(keys, self._map(self._encode_block, keys)):
            write_locked(self.block_path(key[0], key[1:]), data)
            self._written_etags[key] = make_etag(data)
        self._dirty.clear()
        self._derived.clear()
        return [(key[0], list(key[1:])) for key in keys]

    def _encode_block(self, key: BlockKey) -> bytes:
        lvl = self.levels[key[0]]
        _, size = self._block_region(key[0], key[1:])
        block = self._blocks[key][:size[0], :size[1], :size[2]]
        return encode_n5_block(block, lvl.dtype, lvl.compression)


def default_downsample_factors(stack: Stack) -> List[List[int]]:
    """Like the front-end, assume factor two downsampling in X and Y if a
    stack doesn't define its scale levels.
    """
    mirrors = StackMirror.objects.filter(stack=stack)
    min_size = min([min(m.tile_width, m.tile_height) for m in mirrors] or [0])
    max_dim = max(stack.dimension.x - 1, stack.dimension.y - 1)
    max_s = max(0, math.ceil(math.log2(max_dim / min_size))) \
            if min_size > 0 and max_dim > 0 else 0
    return [[2**s, 2**s, 1] for s in range(max_s + 1)]


def create_label_n5(full_path: str, stack: Stack, dataset: str, dtype: str,
                    block_size: List[int], resolution: List[float],
                    volume_type: str):
    """Create an empty N5 container with one dataset per scale level of the
    reference stack. The volume type ("label" or "raw") is stored as "type" in
    the root attributes.
    """
    if stack.downsample_factors:
        downsample_factors = [[int(f.x), int(f.y), int(f.z)] for f in stack.downsample_factors]
    else:
        downsample_factors = default_downsample_factors(stack)

    dimensions = [stack.dimension.x, stack.dimension.y, stack.dimension.z]
    root_attributes = {
        "n5": "2.1.3",
        "type": volume_type,
        "pixelResolution": {
            "unit": "nm",
            "dimensions": resolution,
        },
        "downsamplingFactors": downsample_factors,
    }
    os.makedirs(full_path)
    with open(os.path.join(full_path, 'attributes.json'), 'w') as f:
        json.dump(root_attributes, f)

    for n, factors in enumerate(downsample_factors):
        level_dims = [max(1, int(d / f)) for d, f in zip(dimensions, factors)]
        scale_path = os.path.join(full_path, dataset, f's{n}')
        os.makedirs(scale_path)
        with open(os.path.join(scale_path, 'attributes.json'), 'w') as f:
            json.dump({
                "dataType": dtype,
                "compression": DEFAULT_COMPRESSION,
                "blockSize": block_size,
                "dimensions": level_dims,
                "pixelResolution": {
                    "unit": "nm",
                    "dimensions": [r * f for r, f in zip(resolution, factors)],
                },
                "downsamplingFactors": factors,
            }, f)


def default_labels() -> List[Dict[str, Any]]:
    return [{'value': str(n + 1), 'name': f'Label {n + 1}', 'color': color}
            for n, color in enumerate(DEFAULT_LABEL_COLORS)]


def get_volume_type(metadata: Dict[str, Any]) -> str:
    """The volume type of a writable stack. Writable stacks without one are
    label volumes if their data type is allowed for them and raw volumes
    otherwise.
    """
    volume_type = metadata.get('type')
    if volume_type in VOLUME_TYPES:
        return volume_type
    dtype = metadata.get('dtype', DEFAULT_DTYPE)
    return 'label' if dtype in VOLUME_TYPES['label'] else 'raw'


def is_float_dtype(dtype) -> bool:
    return np.dtype(dtype).kind == 'f'


def parse_label_value(value, dtype) -> Any:
    """Parse a (non-background) label value, e.g. from a string, and check
    that it fits into the data type. Integer data types have integer labels
    (int), float data types finite non-zero labels (float).
    """
    if is_float_dtype(dtype):
        try:
            parsed = float(str(value))
        except ValueError:
            raise ValueError(f'Invalid label value: {value}')
        max_value = float(np.finfo(np.dtype(dtype)).max)
        if not np.isfinite(parsed) or parsed == 0 or abs(parsed) > max_value:
            raise ValueError('Label values need to be finite non-zero numbers')
        return float(np.dtype(dtype).type(parsed))

    max_value = np.iinfo(np.dtype(dtype)).max if dtype in SUPPORTED_DTYPES else 2**64 - 1
    try:
        parsed = int(str(value))
    except ValueError:
        raise ValueError(f'Invalid label value: {value}')
    if parsed < 1 or parsed > max_value:
        raise ValueError(f'Label values need to be between 1 and {max_value}')
    return parsed


def format_label_value(value) -> str:
    """Label values as strings, e.g. for JSON, where uint64 values don't fit
    into numbers. Floats use the shortest representation of their float32
    value.
    """
    if isinstance(value, (float, np.floating)):
        return np.format_float_positional(np.float32(value), trim='-')
    return str(int(value))


def validate_labels(labels, dtype) -> List[Dict[str, Any]]:
    """Labels are stored with their value as string, because uint64 values
    don't fit into JSON numbers.
    """
    if not isinstance(labels, list):
        raise ValueError('Labels have to be a list')
    result = []
    seen = set()
    for label in labels:
        if not isinstance(label, dict):
            raise ValueError('Each label needs to be an object')
        value = parse_label_value(label.get('value'), dtype)
        if value in seen:
            raise ValueError(f'Label value {value} is used more than once')
        seen.add(value)
        result.append({
            'value': format_label_value(value),
            'name': str(label.get('name') or f'Label {value}'),
            'color': str(label.get('color') or '#ffffff'),
        })
    return result


def parse_location(location) -> Dict[str, Any]:
    """A painting location: integer voxel coordinates of the reference stack
    (x, y, z) and the zoom level (s).
    """
    if not isinstance(location, dict):
        raise ValueError('The location needs to be an object')
    result: Dict[str, Any] = {}
    for c in ('x', 'y', 'z'):
        value = location.get(c)
        if not isinstance(value, int) or isinstance(value, bool):
            raise ValueError(f'The location needs an integer "{c}"')
        result[c] = value
    s = location.get('s')
    if not isinstance(s, (int, float)) or isinstance(s, bool) or not math.isfinite(s):
        raise ValueError('The location needs a finite zoom level "s"')
    result['s'] = s
    return result


def writable_stack_info(writable_stack: WritableStack, user: User,
                        shares=None) -> Dict[str, Any]:
    metadata = dict(writable_stack.metadata)
    metadata['type'] = get_volume_type(metadata)
    info = {
        'id': writable_stack.id,
        'user_id': writable_stack.user_id,
        'owner': writable_stack.user.username,
        'project_id': writable_stack.project_id,
        'stack_id': writable_stack.stack_id,
        'name': writable_stack.name,
        'path': writable_stack.path,
        'filetype': writable_stack.filetype,
        'metadata': metadata,
        'creation_time': writable_stack.creation_time.isoformat(),
        'edition_time': writable_stack.edition_time.isoformat(),
        'is_owner': writable_stack.user_id == user.id,
    }
    # Only owners see whom a writable stack is shared with.
    if writable_stack.user_id == user.id:
        if shares is None:
            shares = list(writable_stack.shares.values_list('user_id', flat=True))
        info['shared_with'] = sorted(shares)
    return info


def get_owned_writable_stack(user: User, project_id, writable_stack_id,
                             lock: bool = False) -> WritableStack:
    """A writable stack of the user. With lock, its row is locked until the
    end of the transaction, e.g. so that concurrent metadata changes don't
    overwrite each other.
    """
    queryset = WritableStack.objects.select_for_update() if lock else WritableStack.objects
    writable_stack = get_object_or_404(queryset, pk=writable_stack_id,
                                       project_id=project_id)
    if writable_stack.user_id != user.id:
        raise PermissionError('Only the owner of a writable stack can change it')
    return writable_stack


def check_data_writable(writable_stack: WritableStack) -> None:
    """Fail if the data of a writable stack can't be changed right now."""
    if writable_stack.metadata.get('status') == STATUS_RASTERIZING:
        raise ValueError('This painting layer is still being created from '
                         'volumes and can\'t be changed until this is done')


def get_readable_writable_stack(user: User, project_id, writable_stack_id) -> WritableStack:
    writable_stack = get_object_or_404(WritableStack, pk=writable_stack_id,
                                       project_id=project_id)
    if writable_stack.user_id != user.id and not user.is_superuser and \
            not writable_stack.shares.filter(user_id=user.id).exists():
        raise PermissionError('This writable stack isn\'t shared with you')
    return writable_stack


def read_access_cache_key(user_id, writable_stack_id) -> str:
    return f'catmaid-writable-stack-read-access-{int(user_id)}-{int(writable_stack_id)}'


def forget_read_access(user_ids, writable_stack_id) -> None:
    """Remove cached read access of users to a writable stack, e.g. after a
    share was removed. This only affects the cache of the current process.
    """
    cache.delete_many([read_access_cache_key(user_id, writable_stack_id)
                       for user_id in user_ids])


def get_readable_writable_stack_path(user: User, project_id, writable_stack_id) -> str:
    """The path of a writable stack the user can read: with browse or
    annotate permissions in the project (like requires_user_role()) and as
    owner, superuser or user it is shared with. The result is cached for
    WRITABLE_STACK_READ_ACCESS_CACHE_TIMEOUT seconds, so that loading many
    blocks doesn't check this for every block.
    """
    timeout = getattr(settings, 'WRITABLE_STACK_READ_ACCESS_CACHE_TIMEOUT', 0)
    key = read_access_cache_key(user.id, writable_stack_id) \
            if timeout and user.id is not None else None
    if key:
        cached = cache.get(key)
        if cached is not None and cached[0] == int(project_id):
            return cached[1]

    project = get_object_or_404(Project, pk=project_id)
    if not check_user_role(user, project, [UserRole.Browse, UserRole.Annotate]):
        raise PermissionError(f"User '{user.username}' with ID {user.id} does not "
                              f"have the required permissions in project {int(project_id)}")
    writable_stack = get_readable_writable_stack(user, project_id, writable_stack_id)
    if key:
        cache.set(key, (int(project_id), writable_stack.path), timeout)
    return writable_stack.path


def create_writable_stack(user: User, project: Project, stack: Stack, name: str,
                          metadata: Dict[str, Any]) -> WritableStack:
    """Create a writable stack for a reference stack with an empty N5 dataset
    that has the dimensions and scale levels of the reference stack. The
    metadata can define the "type", "dtype", "block_size" and "labels" (see
    WritableStackList.post()).
    """
    volume_type = str(metadata.get('type') or DEFAULT_VOLUME_TYPE).lower()
    if volume_type not in VOLUME_TYPES:
        raise ValueError(f'Unsupported volume type: {volume_type}, use one '
                         f'of: {", ".join(VOLUME_TYPES.keys())}')
    allowed_dtypes = VOLUME_TYPES[volume_type]
    dtype = str(metadata.get('dtype') or allowed_dtypes[0]).lower()
    if dtype not in allowed_dtypes:
        raise ValueError(f'Unsupported data type for {volume_type} volumes: '
                         f'{dtype}, use one of: {", ".join(allowed_dtypes)}')

    block_size = metadata.get('block_size') or DEFAULT_BLOCK_SIZE
    if not isinstance(block_size, list) or len(block_size) != 3 or \
            any(not isinstance(b, int) or b < 1 or b > 1024 for b in block_size):
        raise ValueError('The block size needs to be three integers between 1 and 1024')

    if 'labels' in metadata:
        labels = validate_labels(metadata['labels'], dtype)
    else:
        labels = default_labels() if volume_type == 'raw' else []

    resolution = [stack.resolution.x, stack.resolution.y, stack.resolution.z]
    metadata = {
        'dataset': DEFAULT_DATASET,
        'type': volume_type,
        'dtype': dtype,
        'compression': DEFAULT_COMPRESSION,
        'block_size': block_size,
        'dataset_size': [stack.dimension.x, stack.dimension.y, stack.dimension.z],
        'resolution': resolution,
        'voxel_offset': [0, 0, 0],
        'labels': labels,
        'last_update_time': datetime.datetime.now(tz=datetime.timezone.utc).isoformat(),
    }

    with transaction.atomic():
        writable_stack = WritableStack.objects.create(
                user_id=user.id,
                project_id=project.id,
                stack_id=stack.id,
                name=name,
                path='',
                filetype='n5',
                metadata=metadata)

        # Store per project. The random part keeps the location from
        # being guessed, in case the media folder is publicly served.
        filename = f'{project.id}-{stack.id}-{user.id}-' \
                   f'{writable_stack.id}-{secrets.token_hex(8)}.n5'
        writable_stack.path = f'{project.id}/{filename}'
        writable_stack.save()

        create_label_n5(get_writable_stack_path(writable_stack.path), stack,
                        metadata['dataset'], dtype, block_size, resolution,
                        volume_type)

    writable_stack.refresh_from_db()
    return writable_stack


class WritableStackList(APIView):
    """Access to writable stacks."""

    @method_decorator(requires_user_role([UserRole.Browse, UserRole.Annotate]))
    def get(self, request:HttpRequest, project_id) -> JsonResponse:
        """List the writable stacks of the current user in this project and
        the ones other users shared with them.
        ---
        parameters:
        - name: project_id
          description: Project of the writable stacks
          type: integer
          paramType: path
          required: true
        - name: stack_id
          description: Only list writable stacks for this reference stack
          type: integer
          paramType: query
          required: false
        """
        writable_stacks = WritableStack.objects.filter(project_id=project_id) \
            .filter(user_id=request.user.id) | \
            WritableStack.objects.filter(project_id=project_id,
                                         shares__user_id=request.user.id)
        stack_id = request.query_params.get('stack_id')
        if stack_id is not None:
            writable_stacks = writable_stacks.filter(stack_id=int(stack_id))
        writable_stacks = writable_stacks.distinct().select_related('user') \
            .order_by('name', 'id')

        shares: Dict[int, List[int]] = {}
        for ws_id, user_id in WritableStackShare.objects.filter(
                writable_stack__user_id=request.user.id,
                writable_stack__project_id=project_id).values_list(
                        'writable_stack_id', 'user_id'):
            shares.setdefault(ws_id, []).append(user_id)

        return JsonResponse([writable_stack_info(ws, request.user, shares.get(ws.id, []))
                             for ws in writable_stacks], safe=False)

    @method_decorator(requires_user_role(UserRole.Annotate))
    def post(self, request:HttpRequest, project_id) -> JsonResponse:
        """Create a new writable stack for a reference stack. It is an empty N5
        dataset with the dimensions and scale levels of the reference stack.
        ---
        parameters:
        - name: project_id
          description: Project of the writable stack
          type: integer
          paramType: path
          required: true
        - name: stack_id
          description: The reference stack
          type: integer
          paramType: form
          required: true
        - name: name
          description: Name of the new writable stack
          type: string
          paramType: form
          required: true
        - name: metadata
          description: |
            Optional JSON object with "type" ("label" (default) or
            "raw"), "dtype" (uint32 (default) or uint64 for label volumes,
            uint8 (default), uint16 or float32 for raw volumes), "block_size"
            (default [256, 256, 1]) and "labels". Label volumes paint labels
            of the label space of the stack, by default they have no own
            labels.
          type: string
          paramType: form
          required: false
        """
        if not n5_writing_enabled:
            raise ConfigurationError('N5 writing is not enabled, dependency pyn5 missing')

        project = get_object_or_404(Project, pk=project_id)

        stack_id_param = request.data.get('stack_id')
        if stack_id_param is None:
            raise ValueError('Need stack_id parameter')
        stack = get_object_or_404(Stack, pk=int(stack_id_param))

        name = request.data.get('name', None)
        if not name:
            raise ValueError('Need name parameter')

        metadata_param = request.data.get('metadata', None)
        metadata = json.loads(metadata_param) if metadata_param else {}
        if not isinstance(metadata, dict):
            raise ValueError('The metadata parameter has to be a JSON object')

        writable_stack = create_writable_stack(request.user, project, stack,
                                               name, metadata)
        return JsonResponse(writable_stack_info(writable_stack, request.user))


class WritableStackDetail(APIView):

    @method_decorator(requires_user_role([UserRole.Browse, UserRole.Annotate]))
    def get(self, request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
        """Get a writable stack of the current user or one shared with them.
        """
        writable_stack = get_readable_writable_stack(request.user, project_id,
                                                     writable_stack_id)
        return JsonResponse(writable_stack_info(writable_stack, request.user))

    @method_decorator(requires_user_role(UserRole.Annotate))
    def post(self, request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
        """Rename a writable stack or update its labels. Only the owner can do
        this.
        ---
        parameters:
        - name: name
          description: The new name
          type: string
          paramType: form
          required: false
        - name: labels
          description: |
            JSON list of label objects with "value", "name" and "color".
            Replaces all existing labels.
          type: string
          paramType: form
          required: false
        """
        writable_stack = get_owned_writable_stack(request.user, project_id,
                                                  writable_stack_id, lock=True)
        name = request.data.get('name')
        if name is not None:
            if not name:
                raise ValueError('The name can\'t be empty')
            writable_stack.name = name
        labels = request.data.get('labels')
        if labels is not None:
            writable_stack.metadata['labels'] = validate_labels(json.loads(labels),
                    writable_stack.metadata.get('dtype', DEFAULT_DTYPE))
        writable_stack.save()
        writable_stack.refresh_from_db()
        return JsonResponse(writable_stack_info(writable_stack, request.user))

    @method_decorator(requires_user_role(UserRole.Annotate))
    def delete(self, request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
        """Delete a writable stack and its N5 data. Only the owner can do
        this.
        """
        writable_stack = get_owned_writable_stack(request.user, project_id,
                                                  writable_stack_id)
        full_path = os.path.realpath(get_writable_stack_path(writable_stack.path))
        base_path = os.path.realpath(get_writable_stack_path(''))
        readers = [writable_stack.user_id] + \
                list(writable_stack.shares.values_list('user_id', flat=True))
        # Don't remove files while blocks are written, e.g. in the background.
        lock_writable_stack(writable_stack.id)
        writable_stack.delete()
        forget_read_access(readers, writable_stack_id)
        # Only remove N5 folders inside the writable stack folder
        if writable_stack.path and full_path.startswith(base_path + os.sep) \
                and os.path.isdir(full_path):
            shutil.rmtree(full_path)
        return JsonResponse({
            'deleted': True,
            'id': int(writable_stack_id),
        })


class WritableStackShares(APIView):

    @method_decorator(requires_user_role(UserRole.Annotate))
    def post(self, request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
        """Set the users a writable stack is shared with. They can display it,
        but not change it. Only the owner can do this.
        ---
        parameters:
        - name: user_ids
          description: All users the writable stack should be shared with.
          type: array
          items:
            type: integer
          paramType: form
          required: false
        """
        writable_stack = get_owned_writable_stack(request.user, project_id,
                                                  writable_stack_id)
        user_ids = set(get_request_list(request.data, 'user_ids', [], map_fn=int))
        user_ids.discard(writable_stack.user_id)
        known_ids = set(User.objects.filter(id__in=user_ids).values_list('id', flat=True))
        unknown = user_ids - known_ids
        if unknown:
            raise ValueError(f'Unknown users: {", ".join(map(str, sorted(unknown)))}')

        with transaction.atomic():
            existing = set(writable_stack.shares.values_list('user_id', flat=True))
            writable_stack.shares.filter(user_id__in=existing - user_ids).delete()
            WritableStackShare.objects.bulk_create([
                WritableStackShare(writable_stack=writable_stack, user_id=user_id)
                for user_id in sorted(user_ids - existing)])
        forget_read_access(existing - user_ids, writable_stack.id)

        return JsonResponse(writable_stack_info(writable_stack, request.user))


@transaction.non_atomic_requests
def serve_writable_stack_file(request:HttpRequest, project_id, writable_stack_id,
                              path) -> HttpResponse:
    """Serve a file of the N5 container of a writable stack, if the user owns
    it or it is shared with them and has browse or annotate permissions in the
    project. Responses have an ETag with the content hash, which is the state
    identifier of blocks. Browsers have to revalidate cached responses.

    Clients load many blocks, so this is kept cheap: read access is cached
    (see get_readable_writable_stack_path()) and requests don't run in a
    transaction.
    """
    root = os.path.realpath(get_writable_stack_path(
            get_readable_writable_stack_path(request.user, project_id, writable_stack_id)))
    full_path = os.path.realpath(os.path.join(root, path))
    if full_path != root and not full_path.startswith(root + os.sep):
        return HttpResponse(status=404)

    if os.path.isdir(full_path):
        # Groups exist, but have no content.
        return HttpResponse(b'', content_type='text/plain')

    data = read_locked(full_path)
    if data is None:
        return HttpResponse(status=404)

    etag = make_etag(data)
    if_none_match = [normalize_etag(e.strip()) for e in
                     request.headers.get('If-None-Match', '').split(',')]
    if etag in if_none_match:
        response = HttpResponse(status=304)
    else:
        content_type = 'application/json' if full_path.endswith('.json') \
                else 'application/octet-stream'
        response = HttpResponse(data, content_type=content_type)
    response['ETag'] = etag
    response['Cache-Control'] = 'private, no-cache'
    return response


def lock_writable_stack(writable_stack_id: int) -> None:
    """Serialize all writes into a writable stack until the end of the current
    transaction, also across processes.
    """
    cursor = connection.cursor()
    cursor.execute('SELECT pg_advisory_xact_lock(%s, %s)',
                   (ADVISORY_LOCK_NAMESPACE, writable_stack_id))


def schedule_scale_level_update(writable_stack: WritableStack,
                                pending: PendingUpdates) -> bool:
    """Make sure that a Celery task updates the coarser scale levels of a
    locked writable stack. Returns False if they have to be updated right away
    instead.
    """
    if not getattr(settings, 'WRITABLE_STACK_BACKGROUND_SCALE_LEVELS', True) or \
            not getattr(settings, 'CELERY_BROKER_URL', None):
        return False
    if pending.regions:
        # The task that is already scheduled does this as well.
        return not pending.is_overdue()
    # Don't let every save wait for a broker that isn't available.
    unavailable_key = 'writable-stack-broker-unavailable'
    if cache.get(unavailable_key):
        return False
    try:
        update_scale_levels_task.apply_async((writable_stack.id,),
                countdown=BACKGROUND_UPDATE_DELAY, retry=False)
    except Exception as e:
        logger.error('Could not schedule the scale level update of painting '
                     f'layer {writable_stack.id}, doing it right away: {e}')
        cache.set(unavailable_key, True, BACKGROUND_UPDATE_TIMEOUT)
        return False
    pending.task_time = time.time()
    return True


def update_pending_scale_levels(writable_stack_id: int, single_level: bool = False) -> bool:
    """Update the coarser scale levels of a writable stack after saves and let
    the clients of its owner know. With `single_level`, only one scale level
    is updated. Returns whether there are updates left.
    """
    with transaction.atomic():
        lock_writable_stack(writable_stack_id)
        writable_stack = WritableStack.objects.filter(pk=writable_stack_id).first()
        if writable_stack is None:
            return False
        root = get_writable_stack_path(writable_stack.path)
        pending = PendingUpdates(root)
        if not pending.regions:
            return False
        volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
        volume.update_next_level(pending)
        while pending.regions and not single_level:
            volume.update_next_level(pending)
        pending.task_time = time.time()
        written = volume.flush_updates(pending)
        has_more = bool(pending.regions)

    try:
        msg_user(writable_stack.user_id, 'writable-stack-blocks-changed', {
            'project_id': writable_stack.project_id,
            'writable_stack_id': writable_stack.id,
            'blocks': [{
                'scale_level': level,
                'grid_position': grid_position,
                'etag': volume.block_etag(level, grid_position),
            } for level, grid_position in written],
            'done': not has_more,
        })
    except Exception as e:
        logger.error('Could not send async message to user')
        logger.exception(e)
    return has_more


@shared_task()
def update_scale_levels_task(writable_stack_id: int) -> str:
    """Update the coarser scale levels of a writable stack after saves. It is
    only locked for one scale level at a time, so that new saves don't have to
    wait for long. Their updates are done as well.
    """
    n_steps = 1
    while update_pending_scale_levels(writable_stack_id, single_level=True):
        n_steps += 1
    return f'Updated painting layer {writable_stack_id} in {n_steps} steps'


@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def write_blocks(request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
    """Write changed voxels of blocks of one scale level and update all other
    scale levels accordingly.

    Each block is sent as file in the N5 block format (`block<i>`), together
    with a uint8 N5 block (`mask<i>`) in which non-zero values mark the voxels
    to write. Other voxels keep their current value. Both are encoded like the
    dataset (e.g. by n5-wasm) and are either full size blocks of the scale
    level or only cover the region of the block that contains the voxels to
    write. The position of this region in the block is its "offset" then.

    The write fails with status 409 (BlockStateMatchingError), if the state
    identifier (ETag) of any of the blocks doesn't match its current one, and
    nothing is written then. The response lists the new state identifiers of
    all written blocks.

    Coarser scale levels are updated by a Celery task shortly afterwards, if
    Celery is available and WRITABLE_STACK_BACKGROUND_SCALE_LEVELS isn't
    disabled. "background" is true in the response then, and the clients of
    the owner get "writable-stack-blocks-changed" messages with the changed
    blocks. Blocks that only changed by such an update since the client read
    them can still be written with their former state identifier. They are
    marked as "rebased" in the response, because the client doesn't have all
    of their current data.
    ---
    parameters:
    - name: scale_level
      description: Scale level of the blocks
      type: integer
      paramType: form
      required: true
    - name: blocks
      description: |
        JSON list of objects with the "grid_position" ([x, y, z]) and the
        "etag" (state identifier, null for blocks that don't exist yet) of each
        block. If the data and mask of a block only cover a part of it, its
        "offset" is the first voxel ([x, y, z]) of this part, relative to the
        block. The data of the i-th block is the file block<i> and its mask
        is the file mask<i>.
      type: string
      paramType: form
      required: true
    - name: location
      description: |
        JSON object with the last painting location, stored as
        "last_location" in the metadata if the write succeeds: integer
        voxel coordinates of the reference stack ("x", "y", "z") and the
        zoom level ("s").
      type: string
      paramType: form
      required: false
    """
    if not n5_writing_enabled:
        raise ConfigurationError('N5 writing is not enabled, dependency pyn5 missing')

    writable_stack = get_owned_writable_stack(request.user, project_id,
                                              writable_stack_id)
    check_data_writable(writable_stack)

    scale_level = request.POST.get('scale_level')
    if scale_level is None:
        raise ValueError('Need parameter "scale_level"')
    scale_level = int(scale_level)

    blocks = json.loads(request.POST.get('blocks', '[]'))
    if not isinstance(blocks, list) or not blocks:
        raise ValueError('Need parameter "blocks" with a list of blocks')
    if len(blocks) > MAX_BLOCKS_PER_WRITE:
        raise ValueError(f'At most {MAX_BLOCKS_PER_WRITE} blocks can be written at once')

    location = request.POST.get('location')
    if location is not None:
        location = parse_location(json.loads(location))

    root = get_writable_stack_path(writable_stack.path)
    dataset = writable_stack.metadata.get('dataset', DEFAULT_DATASET)

    with transaction.atomic():
        lock_writable_stack(writable_stack.id)

        volume = LabelVolume(root, dataset)
        pending = PendingUpdates(root)
        if scale_level < 0 or scale_level >= len(volume.levels):
            raise ValueError(f'Invalid scale level: {scale_level}')
        level = volume.levels[scale_level]
        max_num_elements = int(np.prod(level.block_size))

        decoded = []
        stale = []
        rebased = set()
        seen = set()
        for i, block_info in enumerate(blocks):
            grid_position = [int(c) for c in block_info.get('grid_position', [])]
            if not volume.is_valid_block(scale_level, grid_position):
                raise ValueError(f'Invalid block position: {grid_position}')
            if tuple(grid_position) in seen:
                raise ValueError(f'Block {grid_position} is listed more than once')
            seen.add(tuple(grid_position))

            current_etag = volume.block_etag(scale_level, grid_position)
            client_etag = normalize_etag(block_info.get('etag'))
            if client_etag != current_etag:
                key = block_key(scale_level, grid_position)
                if not pending.is_superseded(key, client_etag):
                    stale.append({
                        'scale_level': scale_level,
                        'grid_position': grid_position,
                        'etag': current_etag,
                    })
                    continue
                rebased.add(key)

            block_file = request.FILES.get(f'block{i}')
            mask_file = request.FILES.get(f'mask{i}')
            if not block_file or not mask_file:
                raise ValueError(f'Need files block{i} and mask{i}')
            data = decode_n5_block(block_file.read(), level.dtype,
                                   level.compression, max_num_elements)
            mask = decode_n5_block(mask_file.read(), 'uint8',
                                   level.compression, max_num_elements)
            offset = block_info.get('offset')
            if offset is None:
                offset = [0, 0, 0]
                if not np.array_equal(data.shape, level.block_size) or \
                        not np.array_equal(mask.shape, level.block_size):
                    raise ValueError(f'Block {grid_position} and its mask need to have '
                                     f'the block size {level.block_size.tolist()}, '
                                     'if they have no offset')
            else:
                if not isinstance(offset, list) or len(offset) != 3:
                    raise ValueError(f'Invalid offset of block {grid_position}: {offset}')
                offset = [int(c) for c in offset]
                if data.shape != mask.shape:
                    raise ValueError(f'Block {grid_position} and its mask need to '
                                     'have the same size')
                if min(offset) < 0 or any(o + n > b for o, n, b in
                        zip(offset, data.shape, level.block_size.tolist())):
                    raise ValueError(f'The data of block {grid_position} with size '
                                     f'{list(data.shape)} and offset {offset} doesn\'t fit into '
                                     f'the block size {level.block_size.tolist()}')
            decoded.append((grid_position, data, mask, offset))

        if stale:
            raise BlockStateMatchingError('Some blocks were changed in the '
                    'meantime and nothing was written', stale)

        changed_coords = []
        changed_values = []
        volume.load_blocks(block_key(scale_level, d[0]) for d in decoded)
        for grid_position, data, mask, offset in decoded:
            coords, values = volume.apply_masked_block(scale_level, grid_position,
                                                       data, mask, offset)
            changed_coords.append(coords)
            changed_values.append(values)
        coords = np.concatenate(changed_coords)
        values = np.concatenate(changed_values)

        background = len(coords) > 0 and scale_level < len(volume.levels) - 1 and \
                schedule_scale_level_update(writable_stack, pending)
        if background or pending.regions:
            # Without background, this catches up on earlier updates, too.
            for block_coords in changed_coords:
                if len(block_coords) > 0:
                    pending.add(scale_level, level.block_size,
                                block_coords.min(axis=0), block_coords.max(axis=0) + 1)
            # Remember the updates before any block is written.
            pending.save()
            volume.propagate(scale_level, coords, values, update_coarser=False)
            while pending.regions and not background:
                volume.update_next_level(pending)
        else:
            volume.propagate(scale_level, coords, values)
        written = volume.flush_updates(pending)

        result_blocks: Dict[BlockKey, Dict[str, Any]] = {}
        for level_index, grid_position in written:
            result_blocks[block_key(level_index, grid_position)] = {
                'scale_level': level_index,
                'grid_position': grid_position,
                'etag': volume.block_etag(level_index, grid_position),
            }
        # Report the state of all sent blocks, also if nothing changed.
        for grid_position, _, _, _ in decoded:
            key = block_key(scale_level, grid_position)
            if key not in result_blocks:
                result_blocks[key] = {
                    'scale_level': scale_level,
                    'grid_position': grid_position,
                    'etag': volume.block_etag(scale_level, grid_position),
                }

        for key in rebased:
            result_blocks[key]['rebased'] = True

        if written:
            writable_stack.metadata['last_update_time'] = \
                    datetime.datetime.now(tz=datetime.timezone.utc).isoformat()
        if location is not None:
            writable_stack.metadata['last_location'] = location
        if written or location is not None:
            writable_stack.save()

    return JsonResponse({
        'n_changed_voxels': int(len(coords)),
        'blocks': list(result_blocks.values()),
        'background': background,
    })


@api_view(['GET'])
@requires_user_role([UserRole.Browse, UserRole.Annotate])
def nearest_label(request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
    """Find the labeled (non-background) voxel of a writable stack that is
    closest to a location, e.g. to move the view to painted data. Distances
    are physical, the resolution of the reference stack is used. Changes that
    haven't been sent to the server yet aren't considered.

    Returns the voxel ("x", "y", "z") on scale level zero and its "label" (as
    string) with "found" being true, or only "found": false if nothing is
    labeled.
    ---
    parameters:
    - name: x
      description: X coordinate in voxels of the reference stack (scale level zero)
      type: number
      paramType: query
      required: true
    - name: y
      description: Y coordinate in voxels of the reference stack (scale level zero)
      type: number
      paramType: query
      required: true
    - name: z
      description: Z coordinate in voxels of the reference stack (scale level zero)
      type: number
      paramType: query
      required: true
    """
    writable_stack = get_readable_writable_stack(request.user, project_id,
                                                 writable_stack_id)
    try:
        point = [float(request.GET[c]) for c in ('x', 'y', 'z')]
    except (KeyError, ValueError):
        raise ValueError('Need numeric parameters "x", "y" and "z"')

    root = get_writable_stack_path(writable_stack.path)
    dataset = writable_stack.metadata.get('dataset', DEFAULT_DATASET)
    volume = LabelVolume(root, dataset)
    stack = writable_stack.stack
    resolution = [stack.resolution.x, stack.resolution.y, stack.resolution.z]

    nearest = volume.nearest_labeled_voxel(point, resolution)
    if nearest is None:
        return JsonResponse({'found': False})
    (x, y, z), label = nearest
    return JsonResponse({
        'found': True,
        'x': x,
        'y': y,
        'z': z,
        'label': format_label_value(label),
    })


@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def merge_labels(request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
    """Merge one label into another one in the whole writable stack: all
    voxels with the source label get the target label, on all scale levels.
    Only the owner can do this. Clients have to reload cached blocks
    afterwards.
    ---
    parameters:
    - name: source
      description: The label to replace (not 0)
      type: string
      paramType: form
      required: true
    - name: target
      description: The label that replaces it (not 0)
      type: string
      paramType: form
      required: true
    """
    if not n5_writing_enabled:
        raise ConfigurationError('N5 writing is not enabled, dependency pyn5 missing')

    writable_stack = get_owned_writable_stack(request.user, project_id,
                                              writable_stack_id)
    check_data_writable(writable_stack)
    dtype = writable_stack.metadata.get('dtype', DEFAULT_DTYPE)
    source = parse_label_value(request.POST.get('source'), dtype)
    target = parse_label_value(request.POST.get('target'), dtype)
    if source == target:
        raise ValueError('Source and target label need to be different')

    root = get_writable_stack_path(writable_stack.path)
    dataset = writable_stack.metadata.get('dataset', DEFAULT_DATASET)

    with transaction.atomic():
        lock_writable_stack(writable_stack.id)

        volume = LabelVolume(root, dataset)
        # The replacement expects matching scale levels.
        pending = PendingUpdates(root)
        while pending.regions:
            volume.update_next_level(pending)
        volume.flush_updates(pending)
        n_changed, written = volume.replace_label(source, target)
        if written and pending.superseded:
            # Changes that are based on data before the merge are conflicts.
            pending.superseded.clear()
            pending.save()

        if written:
            writable_stack.metadata['last_update_time'] = \
                    datetime.datetime.now(tz=datetime.timezone.utc).isoformat()
            writable_stack.save()

    return JsonResponse({
        'n_changed_voxels': int(n_changed),
        'n_changed_blocks': len({(level, *position) for level, position in written}),
    })


class ZipStreamBuffer:
    """A write-only file object for zipfile.ZipFile, whose written bytes are
    taken out in chunks. It can't seek, so ZipFile writes sizes after each
    file's data.
    """
    def __init__(self) -> None:
        self.chunks: List[bytes] = []

    def write(self, data: bytes) -> int:
        self.chunks.append(bytes(data))
        return len(data)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        # Nothing to close, the chunks are taken out with take().
        pass

    def take(self) -> bytes:
        data = b''.join(self.chunks)
        self.chunks = []
        return data


def stream_n5_zip(root: str, folder: str, writable_stack_id: int,
                  dataset: str = DEFAULT_DATASET) -> Iterator[bytes]:
    """Stream the files of an N5 container as zip file, in the folder `folder`.
    Writes into the writable stack wait until the zip is complete (or the
    client aborts), so that all scale levels match. Errors after the first
    chunk can only end the response, the client gets an incomplete zip then.
    """
    cursor = connection.cursor()
    # A session lock: this runs after the view returned, outside of a
    # transaction. Writes take the same lock for their transaction.
    cursor.execute('SELECT pg_advisory_lock(%s, %s)',
                   (ADVISORY_LOCK_NAMESPACE, writable_stack_id))
    try:
        # All scale levels have to match.
        pending = PendingUpdates(root)
        if pending.regions:
            volume = LabelVolume(root, dataset)
            while pending.regions:
                volume.update_next_level(pending)
            volume.flush_updates(pending)

        buffer = ZipStreamBuffer()
        with zipfile.ZipFile(buffer, 'w') as archive:
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames.sort()
                for filename in sorted(filenames):
                    full_path = os.path.join(dirpath, filename)
                    if os.path.islink(full_path) or full_path == pending.path:
                        continue
                    data = read_locked(full_path)
                    if data is None:
                        continue
                    try:
                        mtime = os.stat(full_path).st_mtime
                    except FileNotFoundError:
                        continue
                    info = zipfile.ZipInfo(
                            '/'.join([folder] + os.path.relpath(full_path, root).split(os.sep)),
                            date_time=time.localtime(mtime)[:6])
                    info.external_attr = 0o644 << 16
                    # Blocks are compressed already.
                    info.compress_type = zipfile.ZIP_DEFLATED if filename.endswith('.json') \
                            else zipfile.ZIP_STORED
                    archive.writestr(info, data)
                    yield buffer.take()
        yield buffer.take()
    finally:
        cursor.execute('SELECT pg_advisory_unlock(%s, %s)',
                       (ADVISORY_LOCK_NAMESPACE, writable_stack_id))


@transaction.non_atomic_requests
@api_view(['GET'])
@requires_user_role([UserRole.Browse, UserRole.Annotate])
def export_writable_stack(request:HttpRequest, project_id, writable_stack_id) -> StreamingHttpResponse:
    """Download the N5 container of a writable stack as zip file, with all
    scale levels, in the folder "<name>.n5". Its owner and users it is
    shared with can export it. The zip file is streamed while it is created,
    writes into the writable stack wait until it is complete.
    """
    writable_stack = get_readable_writable_stack(request.user, project_id,
                                                 writable_stack_id)
    root = os.path.realpath(get_writable_stack_path(writable_stack.path))
    base_path = os.path.realpath(get_writable_stack_path(''))
    if not writable_stack.path or not root.startswith(base_path + os.sep) \
            or not os.path.isdir(root):
        return HttpResponse(status=404)

    # The same name for the zip file and the folder in it, safe for all
    # systems and tools.
    name = re.sub(r'[^A-Za-z0-9._-]+', '_', writable_stack.name).strip('._') or \
            f'painting-layer-{writable_stack.id}'
    response = StreamingHttpResponse(stream_n5_zip(root, f'{name}.n5', writable_stack.id,
                                         writable_stack.metadata.get('dataset', DEFAULT_DATASET)),
                                     content_type='application/zip')
    response['Content-Disposition'] = f'attachment; filename="{name}.n5.zip"'
    response['Cache-Control'] = 'private, no-cache'
    # Let nginx pass the data on right away instead of buffering it.
    response['X-Accel-Buffering'] = 'no'
    return response
