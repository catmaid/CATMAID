# -*- coding: utf-8 -*-
"""Read and write N5 data in the file system.

This has no knowledge of requests, permissions or database objects. Painting
layers (writable stacks) use LabelVolume to change blocks on all scale levels of
an N5 container, see catmaid.control.writable_stack. Callers have to make sure
that only one of them writes into a container at a time. Blocks are read and
written with the file locks that rust-n5 uses.

N5 stores the first dimension fastest, all arrays here have the axes x, y, z.
"""

import fcntl
import hashlib
import itertools
import json
import math
import os
import struct
import time
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Set, Tuple

import numpy as np

from django.conf import settings


DEFAULT_COMPRESSION = {'type': 'gzip', 'level': -1}

# Big endian numpy types for N5 data types
N5_DTYPES = {
    'uint8': '>u1', 'uint16': '>u2', 'uint32': '>u4', 'uint64': '>u8',
    'int8': '>i1', 'int16': '>i2', 'int32': '>i4', 'int64': '>i8',
    'float32': '>f4', 'float64': '>f8',
}

# Default of the setting WRITABLE_STACK_BLOCK_THREADS, the number of threads
# that read and compress the blocks of a write in parallel.
DEFAULT_BLOCK_THREADS = 4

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


def make_etag(data: bytes) -> str:
    """The state identifier of a block (or any other file) is a hash of its
    content, so that it changes with every write.
    """
    return '"{}"'.format(hashlib.blake2b(data, digest_size=16).hexdigest())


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


def block_checksum(data: bytes, compression: Dict[str, Any]) -> Optional[int]:
    """The CRC32 checksum of the uncompressed voxel data (big endian, first
    dimension fastest) of a block encoded by encode_n5_block(). Clients use it
    to find out if they have the same data already. Returns None if it isn't
    available without decompressing the block (zlib streams).
    """
    if compression.get('type', 'raw') == 'raw':
        ndim = struct.unpack_from('>H', data, 2)[0]
        return zlib.crc32(memoryview(data)[4 + 4 * ndim:])
    if compression.get('useZlib'):
        return None
    # A gzip stream ends with the checksum and the size of its data.
    return struct.unpack('<I', data[-8:-4])[0]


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
        # Checksums of their data, see block_checksum()
        self._written_checksums: Dict[BlockKey, Optional[int]] = {}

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

    def written_block_info(self, level: int, grid_position) -> Dict[str, Any]:
        """Describe the new state of a block written by `flush()` for clients."""
        key = block_key(level, grid_position)
        return {
            'scale_level': key[0],
            'grid_position': list(key[1:]),
            'etag': self._written_etags[key],
            'checksum': self._written_checksums[key],
        }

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

    def stored_block(self, level: int, grid_position) -> Optional[np.ndarray]:
        """Read a block from its file, without keeping it in memory. Blocks at
        the end of the dataset can be smaller than the block size. Returns None
        if the block doesn't exist.
        """
        lvl = self.levels[level]
        data = read_locked(self.block_path(level, grid_position))
        if data is None:
            return None
        return decode_n5_block(data, lvl.dtype, lvl.compression,
                               math.prod(lvl.block_size.tolist()))

    def _read_block(self, key: BlockKey) -> np.ndarray:
        level, grid_position = key[0], key[1:]
        lvl = self.levels[level]
        block_size = tuple(lvl.block_size.tolist())
        _, size = self._block_region(level, grid_position)
        stored = self.stored_block(level, grid_position)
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
        for i in order:
            if block_distances[i] >= best_distance:
                break
            block = self.stored_block(level, blocks[i])
            if block is None:
                continue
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
            self._written_checksums[key] = block_checksum(
                    data, self.levels[key[0]].compression)
        self._dirty.clear()
        self._derived.clear()
        return [(key[0], list(key[1:])) for key in keys]

    def _encode_block(self, key: BlockKey) -> bytes:
        lvl = self.levels[key[0]]
        _, size = self._block_region(key[0], key[1:])
        block = self._blocks[key][:size[0], :size[1], :size[2]]
        return encode_n5_block(block, lvl.dtype, lvl.compression)


def create_n5_container(path: str, dataset: str, dimensions: List[int],
                        downsample_factors: List[List[int]], dtype: str,
                        block_size: List[int], resolution: List[float],
                        volume_type: str) -> None:
    """Create an empty N5 container with one dataset ("s0", "s1", ...) per scale
    level. The dimensions and the resolution (in nm) are the ones of scale level
    zero. The volume type ("label" or "raw") is stored as "type" in the root
    attributes.
    """
    root_attributes = {
        "n5": "2.1.3",
        "type": volume_type,
        "pixelResolution": {
            "unit": "nm",
            "dimensions": resolution,
        },
        "downsamplingFactors": downsample_factors,
    }
    os.makedirs(path)
    with open(os.path.join(path, 'attributes.json'), 'w') as f:
        json.dump(root_attributes, f)

    for n, factors in enumerate(downsample_factors):
        level_dims = [max(1, int(d / f)) for d, f in zip(dimensions, factors)]
        scale_path = os.path.join(path, dataset, f's{n}')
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


def stream_zip(root: str, folder: str, exclude: Iterable[str] = ()) -> Iterator[bytes]:
    """Stream the files of an N5 container as zip file, in the folder `folder`.
    Links and the files in `exclude` (full paths) are left out. The caller has
    to make sure that the container doesn't change in the meantime.
    """
    exclude = set(exclude)
    buffer = ZipStreamBuffer()
    with zipfile.ZipFile(buffer, 'w') as archive:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames.sort()
            for filename in sorted(filenames):
                full_path = os.path.join(dirpath, filename)
                if os.path.islink(full_path) or full_path in exclude:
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


def write_volume(path: str, dataset: str, dimensions: Tuple[int, int, int],
                 data: np.ndarray, dtype: str, block_size: Tuple[int, ...],
                 resolution: List[float]):
    """Write a whole volume with the axes x, y, z into a new dataset without
    scale levels of a new or existing N5 container. The resolution is in nm. This
    needs the optional dependency pyn5. Returns the pyn5 dataset.
    """
    import pyn5

    pyn5.create_dataset(path, dataset, dimensions, block_size, dtype.upper())

    attributes_path = os.path.join(path, dataset, 'attributes.json')
    with open(attributes_path, 'r') as f:
        attributes = json.load(f)
    attributes['pixelResolution'] = {
        'unit': 'nm',
        'dimensions': resolution,
    }
    with open(attributes_path, 'w') as f:
        json.dump(attributes, f)

    n5 = pyn5.open(path, dataset, dtype.upper(), False)
    pyn5.write(n5, (np.array((0, 0, 0)), np.array(dimensions)), data, dtype)
    return n5
