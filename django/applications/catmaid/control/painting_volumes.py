# -*- coding: utf-8 -*-
"""Conversion between volumes (triangle meshes, see catmaid.control.volume)
and painting layers (writable stacks, see catmaid.control.writable_stack).

Volumes are rasterized into new painting layers, each volume with its own
label, big ones by Celery tasks. The other way around, the voxels of a label
of a painting layer become a volume: a surface mesh (marching cubes) or their
convex hull, big ones also by Celery tasks.

Coordinates: voxel i of scale level zero covers [i, i + 1) in stack
coordinates along X and Y, section k is at stack coordinate k. Voxels are
inside a volume if their center (i + 0.5, j + 0.5, k) is.
"""

import collections
import datetime
import functools
import itertools
import logging
import math
import os
import shutil
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from scipy import ndimage
import trimesh

from celery import shared_task

from django.conf import settings
from django.db import transaction
from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils.html import escape

from rest_framework.decorators import api_view

from catmaid.consumers import msg_user
from catmaid.control.authentication import requires_user_role
from catmaid.control.common import ConfigurationError, get_request_bool, get_request_list
from catmaid.control.label_space import add_label
from catmaid.control.message import notify_user
from catmaid.control.volume import TriangleMeshVolume, get_volume_data
from catmaid.control.writable_stack import (DEFAULT_DATASET,
        DEFAULT_LABEL_COLORS, STATUS_RASTERIZING, LabelVolume,
        create_writable_stack, decode_n5_block, get_readable_writable_stack,
        get_writable_stack_path, label_mode, n5_writing_enabled,
        parse_label_value, read_locked, writable_stack_info)
from catmaid.history import record_action
from catmaid.models import (ClassInstance, Message, Project, ProjectStack,
        Stack, UserRole, WritableStack)


logger = logging.getLogger(__name__)


# Volumes are rasterized on scale level zero. At most this many voxels of it
# can be in the bounding box of the exported volumes. Exports with at most
# DEFAULT_SYNC_EXPORT_VOXELS voxels are rasterized right away, bigger ones by
# Celery tasks.
DEFAULT_MAX_EXPORT_VOXELS = 2**33
DEFAULT_SYNC_EXPORT_VOXELS = 2**26
# Meshes are created from at most this many voxels (the bounding box of the
# painted blocks on the used scale level), in the background from at most
# DEFAULT_MAX_BACKGROUND_MESH_VOXELS.
DEFAULT_MAX_MESH_VOXELS = 2**27
DEFAULT_MAX_BACKGROUND_MESH_VOXELS = 2**28
# Without explicit scale level, the finest scale level with at most this many
# voxels is used, whose surface mesh has at most AUTO_MESH_FACES triangles.
AUTO_MESH_VOXELS = 2**23
AUTO_MESH_FACES = 250_000
# Surface meshes can have at most this many triangles.
MAX_MESH_FACES = 2_000_000

FILL_HOLES_MODES = ('none', '3d', 'section')
MESH_METHODS = ('surface', 'convexhull')


def get_xy_project_stack(project_id, stack_id) -> ProjectStack:
    """The link of a stack to a project. Only XY stacks are supported."""
    link = get_object_or_404(ProjectStack.objects.select_related('stack'),
                             project_id=project_id, stack_id=stack_id)
    if link.orientation != 0:
        raise ValueError('Only stacks with XY orientation are supported')
    return link


def project_to_stack(link: ProjectStack, points: np.ndarray) -> np.ndarray:
    """Project coordinates (N x 3, nm) to scale level zero stack coordinates."""
    t = np.array([link.translation.x, link.translation.y, link.translation.z])
    r = np.array([link.stack.resolution.x, link.stack.resolution.y,
                  link.stack.resolution.z])
    return (np.asarray(points, dtype=np.float64) - t) / r


def stack_to_project(link: ProjectStack, points: np.ndarray) -> np.ndarray:
    t = np.array([link.translation.x, link.translation.y, link.translation.z])
    r = np.array([link.stack.resolution.x, link.stack.resolution.y,
                  link.stack.resolution.z])
    return np.asarray(points, dtype=np.float64) * r + t


def level_to_stack(points: np.ndarray, factors) -> np.ndarray:
    """Positions in voxels of a scale level, where integer positions are voxel
    centers, to stack coordinates of scale level zero.
    """
    f = np.asarray(factors, dtype=np.float64)
    points = np.asarray(points, dtype=np.float64)
    result = (points + 0.5) * f
    # Sections are at integer Z, the center of a coarser voxel is the mean of
    # the sections it covers.
    result[:, 2] = points[:, 2] * f[2] + (f[2] - 1) / 2
    return result


def mesh_section_segments(triangles: np.ndarray, z: float) -> np.ndarray:
    """The line segments (N x 2 x 2, X and Y of both ends) in which triangles
    (N x 3 x 3) intersect the plane at z. Vertices on the plane count as above
    it, so that each crossing triangle has exactly two crossing edges.
    """
    above = triangles[:, :, 2] >= z
    n_above = above.sum(axis=1)
    crossing = (n_above > 0) & (n_above < 3)
    triangles = triangles[crossing]
    above = above[crossing]

    edge_points = np.empty((len(triangles), 3, 2))
    edge_crosses = np.empty((len(triangles), 3), dtype=bool)
    for e, (a, b) in enumerate(((0, 1), (1, 2), (2, 0))):
        pa, pb = triangles[:, a], triangles[:, b]
        edge_crosses[:, e] = above[:, a] != above[:, b]
        dz = np.where(edge_crosses[:, e], pb[:, 2] - pa[:, 2], 1.0)
        t = np.where(edge_crosses[:, e], (z - pa[:, 2]) / dz, 0.0)
        edge_points[:, e] = pa[:, :2] + t[:, None] * (pb[:, :2] - pa[:, :2])
    # The two crossing edges of each triangle
    order = np.argsort(~edge_crosses, axis=1, kind='stable')[:, :2]
    return np.take_along_axis(edge_points, order[:, :, None], axis=1)


def scanline_crossings(segments: np.ndarray, y_min: int, y_max: int,
                       x_min: int, x_max: int) -> Tuple[np.ndarray, np.ndarray]:
    """Where the rows y_min <= j < y_max cross the segments of a section, at the
    height of voxel centers (j + 0.5). Returns the rows and, for each crossing,
    the first column whose voxel center is right of it, sorted by row. Columns
    are clamped to [x_min, x_max]. A segment covers the rows whose centers are
    in [lower end, upper end), so that crossings at vertices count once.
    """
    x0, y0 = segments[:, 0, 0], segments[:, 0, 1]
    x1, y1 = segments[:, 1, 0], segments[:, 1, 1]
    first = np.ceil(np.minimum(y0, y1) - 0.5)
    last = np.ceil(np.maximum(y0, y1) - 0.5)
    first = np.clip(first, y_min, y_max).astype(np.int64)
    last = np.clip(last, y_min, y_max).astype(np.int64)
    n = last - first
    keep = n > 0
    if not np.any(keep):
        empty = np.zeros(0, dtype=np.int64)
        return empty, empty
    x0, y0, x1, y1, first, n = x0[keep], y0[keep], x1[keep], y1[keep], first[keep], n[keep]

    segment = np.repeat(np.arange(len(n)), n)
    starts = np.cumsum(n) - n
    rows = first[segment] + np.arange(len(segment)) - np.repeat(starts, n)
    yc = rows + 0.5
    x = x0[segment] + (yc - y0[segment]) * (x1 - x0)[segment] / (y1 - y0)[segment]
    cols = np.floor(np.clip(x, x_min - 1, x_max + 1) + 0.5).astype(np.int64)
    cols = np.clip(cols, x_min, x_max)
    order = np.argsort(rows, kind='stable')
    return rows[order], cols[order]


def inside_region(rows: np.ndarray, cols: np.ndarray, x_min: int, x_max: int,
                  y_min: int, y_max: int) -> np.ndarray:
    """Which voxels (x, y) of a region of a section are inside, by the parity
    of the crossings left of their centers (even-odd rule).
    """
    width, height = x_max - x_min, y_max - y_min
    start, end = np.searchsorted(rows, [y_min, y_max])
    r, c = rows[start:end] - y_min, cols[start:end]
    in_region = c < x_max
    r, c = r[in_region], np.maximum(c[in_region], x_min) - x_min
    toggles = np.bincount(r * width + c, minlength=width * height) \
            .reshape(height, width)
    return (np.cumsum(toggles, axis=1) & 1).astype(bool).T


class Raster:
    """A mesh in stack coordinates of scale level zero, prepared for
    rasterization section by section.
    """

    def __init__(self, vertices: np.ndarray, faces: np.ndarray, dims: np.ndarray):
        self.triangles = vertices[faces]
        z = self.triangles[:, :, 2]
        self.z_min, self.z_max = z.min(axis=1), z.max(axis=1)
        order = np.argsort(self.z_min, kind='stable')
        self.triangles, self.z_min, self.z_max = \
                self.triangles[order], self.z_min[order], self.z_max[order]
        lo, hi = vertices.min(axis=0), vertices.max(axis=0)
        # Voxels whose center can be inside
        self.min = np.maximum(0, [math.floor(lo[0]), math.floor(lo[1]), math.ceil(lo[2])])
        self.max = np.minimum(dims, [math.ceil(hi[0]), math.ceil(hi[1]), math.floor(hi[2]) + 1])

    def is_empty(self) -> bool:
        return bool(np.any(self.max <= self.min))

    def section(self, z: int) -> Tuple[np.ndarray, np.ndarray]:
        """The scanline crossings (see scanline_crossings()) of a section."""
        n = np.searchsorted(self.z_min, z, side='right')
        candidates = self.triangles[:n][self.z_max[:n] >= z]
        segments = mesh_section_segments(candidates, z)
        return scanline_crossings(segments, int(self.min[1]), int(self.max[1]),
                                  int(self.min[0]), int(self.max[0]))


def block_range(level, lo: np.ndarray, hi: np.ndarray):
    """Grid positions of the blocks of a scale level that intersect the voxel
    region [lo, hi), in Z, Y, X order.
    """
    first = lo // level.block_size
    last = -(-hi // level.block_size)
    for z in range(first[2], last[2]):
        yield z, [(x, y, z) for y in range(first[1], last[1])
                  for x in range(first[0], last[0])]


def rasterize_volumes(volume: LabelVolume, rasters: Sequence[Raster],
                      values: Sequence[Any]) -> List[int]:
    """Write the voxels inside of each mesh with its value into scale level
    zero of an empty label volume, later meshes over earlier ones, and update
    all other scale levels. Returns the number of voxels inside each mesh.
    """
    level = volume.levels[0]
    dtype = np.dtype(level.dtype)
    counts = [0] * len(rasters)
    rasters_values = [(i, r, v) for i, (r, v) in enumerate(zip(rasters, values))
                      if not r.is_empty()]
    if not rasters_values:
        return counts
    lo = np.min([r.min for _, r, _ in rasters_values], axis=0)
    hi = np.max([r.max for _, r, _ in rasters_values], axis=0)

    for grid_z, positions in block_range(level, lo, hi):
        z_start = grid_z * level.block_size[2]
        sections = range(max(lo[2], z_start), min(hi[2], z_start + level.block_size[2]))
        crossings = {(i, z): r.section(z) for i, r, _ in rasters_values
                     for z in sections if r.min[2] <= z < r.max[2]}
        for grid_position in positions:
            offset, size = volume._block_region(0, grid_position)
            block = np.zeros(level.block_size, dtype=dtype)
            for i, r, value in rasters_values:
                x_min, y_min = np.maximum(offset[:2], r.min[:2])
                x_max, y_max = np.minimum(offset[:2] + size[:2], r.max[:2])
                if x_min >= x_max or y_min >= y_max:
                    continue
                for z in sections:
                    if (i, z) not in crossings:
                        continue
                    rows, cols = crossings[(i, z)]
                    inside = inside_region(rows, cols, x_min, x_max, y_min, y_max)
                    counts[i] += int(inside.sum())
                    block[x_min - offset[0]:x_max - offset[0],
                          y_min - offset[1]:y_max - offset[1],
                          z - offset[2]][inside] = value
            if np.any(block):
                volume.set_block(0, grid_position, block)
        volume.flush()
        volume.clear_cache()

    downsample_region(volume, lo, hi)
    return counts


def read_region(volume: LabelVolume, level: int, offset: np.ndarray,
                size: np.ndarray) -> np.ndarray:
    """The voxels of a region of a scale level, zero outside of the dataset."""
    lvl = volume.levels[level]
    result = np.zeros(size, dtype=np.dtype(lvl.dtype))
    end = np.minimum(offset + size, lvl.dims)
    if np.any(end <= offset):
        return result
    for _, positions in block_range(lvl, offset, end):
        for grid_position in positions:
            block_offset = np.array(grid_position) * lvl.block_size
            lo = np.maximum(offset, block_offset)
            hi = np.minimum(end, block_offset + lvl.block_size)
            block = volume.block(level, grid_position)
            result[tuple(slice(a, b) for a, b in zip(lo - offset, hi - offset))] = \
                    block[tuple(slice(a, b) for a, b in zip(lo - block_offset, hi - block_offset))]
    return result


def downsample_region(volume: LabelVolume, lo: np.ndarray, hi: np.ndarray):
    """Compute the coarser scale levels of a region [lo, hi) of scale level
    zero from the next finer level, with label_mode() like painting does.
    Blocks are only written if they aren't empty, i.e. the region should be
    empty before.
    """
    for level in range(1, len(volume.levels)):
        lvl = volume.levels[level]
        fine_dims = volume.levels[level - 1].dims
        ratio = volume._ratio(level, level - 1)
        level_lo = lo // lvl.factors
        level_hi = np.minimum(-(-hi // lvl.factors), lvl.dims)
        for _, positions in block_range(lvl, level_lo, level_hi):
            for grid_position in positions:
                offset, size = volume._block_region(level, grid_position)
                fine_offset = offset * ratio
                fine = read_region(volume, level - 1, fine_offset, size * ratio)
                if not np.any(fine):
                    continue
                inside = [np.arange(n) + o < d for n, o, d in
                          zip(fine.shape, fine_offset, fine_dims)]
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
                values = values.reshape(size)
                if np.any(values):
                    block = np.zeros(lvl.block_size, dtype=fine.dtype)
                    block[:size[0], :size[1], :size[2]] = values
                    volume.set_block(level, grid_position, block)
            volume.flush()
            volume.clear_cache()


def choose_scale_level(volume: LabelVolume, max_voxels: int) -> int:
    """The finest scale level whose painted blocks have a bounding box with at
    most max_voxels voxels, or the coarsest level.
    """
    for level in range(len(volume.levels)):
        blocks = volume.written_blocks(level)
        if len(blocks) == 0:
            return level
        lvl = volume.levels[level]
        size = np.minimum((blocks.max(axis=0) + 1) * lvl.block_size, lvl.dims) - \
                blocks.min(axis=0) * lvl.block_size
        if np.prod(size) <= max_voxels:
            return level
    return len(volume.levels) - 1


def read_label_mask(volume: LabelVolume, level: int, label: Optional[Any],
                    max_voxels: int) -> Tuple[np.ndarray, np.ndarray]:
    """A mask of the voxels of a scale level with a label (any non-zero label
    if None), cropped to them, and its offset in voxels of the level.
    """
    lvl = volume.levels[level]
    blocks = volume.written_blocks(level)
    if len(blocks) == 0:
        return np.zeros((0, 0, 0), dtype=bool), np.zeros(3, dtype=np.int64)
    lo = blocks.min(axis=0) * lvl.block_size
    hi = np.minimum((blocks.max(axis=0) + 1) * lvl.block_size, lvl.dims)
    n_voxels = int(np.prod(hi - lo))
    if n_voxels > max_voxels:
        raise ValueError(f'The painted part of scale level {level} has '
                         f'{n_voxels} voxels, more than {max_voxels}. Please '
                         'use a coarser scale level.')

    mask = np.zeros(hi - lo, dtype=bool)
    max_num_elements = int(np.prod(lvl.block_size))
    for grid_position in blocks:
        data = read_locked(volume.block_path(level, grid_position))
        if data is None:
            continue
        block = decode_n5_block(data, lvl.dtype, lvl.compression, max_num_elements)
        block_mask = block != 0 if label is None else block == label
        start = grid_position * lvl.block_size - lo
        end = np.minimum(start + block_mask.shape, mask.shape)
        mask[start[0]:end[0], start[1]:end[1], start[2]:end[2]] = \
                block_mask[:end[0] - start[0], :end[1] - start[1], :end[2] - start[2]]
    return crop(mask, lo)


def crop(mask: np.ndarray, offset: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Crop a mask to its non-zero voxels."""
    if not np.any(mask):
        return np.zeros((0, 0, 0), dtype=bool), offset
    coords = np.argwhere(mask)
    lo, hi = coords.min(axis=0), coords.max(axis=0) + 1
    return mask[lo[0]:hi[0], lo[1]:hi[1], lo[2]:hi[2]], offset + lo


def clean_mask(mask: np.ndarray, closing: int = 0, fill_holes: str = 'none',
               largest_only: bool = False,
               min_size: int = 0) -> Tuple[np.ndarray, np.ndarray, Dict[str, int]]:
    """Clean up a mask: close gaps (morphological closing with this many
    iterations of a 6-neighborhood), fill holes (enclosed in 3D or in each
    section), keep only the largest object and/or objects with at least
    min_size voxels (26-connected). Returns the mask, the offset of the new
    mask in the old one and the number of objects before and after.
    """
    offset = np.zeros(3, dtype=np.int64)
    if not np.any(mask):
        return np.zeros((0, 0, 0), dtype=bool), offset, {
            'n_objects': 0,
            'n_kept_objects': 0,
        }
    if closing > 0:
        mask = np.pad(mask, closing)
        mask = ndimage.binary_closing(mask, ndimage.generate_binary_structure(3, 1),
                                      iterations=closing)
        offset -= closing
    if fill_holes == '3d':
        mask = ndimage.binary_fill_holes(mask)
    elif fill_holes == 'section':
        mask = mask.copy()
        for z in range(mask.shape[2]):
            mask[:, :, z] = ndimage.binary_fill_holes(mask[:, :, z])
    elif fill_holes != 'none':
        raise ValueError(f'Unknown hole filling mode: {fill_holes}')

    labels, n_objects = ndimage.label(mask, np.ones((3, 3, 3), dtype=bool))
    sizes = np.bincount(labels.ravel())
    sizes[0] = 0
    keep = sizes >= max(1, min_size)
    if largest_only and n_objects > 0:
        largest = np.zeros_like(keep)
        largest[int(np.argmax(sizes))] = True
        keep &= largest
    if not np.all(keep[1:]):
        mask = keep[labels]
    mask, crop_offset = crop(mask, offset)
    return mask, crop_offset, {
        'n_objects': int(n_objects),
        'n_kept_objects': int(np.count_nonzero(keep[1:])),
    }


# The six tetrahedra of a cube (Kuhn triangulation): the paths from corner
# (0, 0, 0) to (1, 1, 1) along the axes, in each order of the axes. All cubes
# use the same ones, so that neighboring tetrahedra share their faces.
_TETRAHEDRA = np.array([
    np.cumsum([np.zeros(3, dtype=np.int64)] + [np.eye(3, dtype=np.int64)[a] for a in axes], axis=0)
    for axes in itertools.permutations(range(3))])


def _case_triangles(case: int) -> List[List[Tuple[int, int]]]:
    """The triangles of the surface in a tetrahedron, as edges (pairs of local
    vertex indices) on which their vertices are, for a set of inside vertices
    (bit i of case for vertex i).
    """
    inside = [v for v in range(4) if case >> v & 1]
    outside = [v for v in range(4) if not case >> v & 1]
    if len(inside) == 1:
        return [[(inside[0], o) for o in outside]]
    if len(inside) == 3:
        return [[(i, outside[0]) for i in inside]]
    if len(inside) == 2:
        (i1, i2), (o1, o2) = inside, outside
        quad = [(i1, o1), (i1, o2), (i2, o2), (i2, o1)]
        return [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]]
    return []


_CASE_TRIANGLES = [_case_triangles(case) for case in range(16)]

# The corners of a cube: bit 0, 1 and 2 of the index are X, Y and Z.
_CUBE_CORNERS = np.array([[c & 1, c >> 1 & 1, c >> 2 & 1] for c in range(8)])

# An edge or diagonal of a cube, as pair of corner indices, the smaller first
CubeEdge = Tuple[int, int]


def cube_edge(a: int, b: int) -> CubeEdge:
    return (a, b) if a < b else (b, a)


def _on_common_face(a: CubeEdge, b: CubeEdge) -> bool:
    """Whether two cube edges (corner pairs) are on the same face."""
    corners = _CUBE_CORNERS[list(a) + list(b)]
    return bool(np.any(np.all(corners == corners[0], axis=0)))


def _triangulate_loop(loop: List[CubeEdge],
                      position) -> Optional[List[Tuple[int, int, int]]]:
    """Triangulate a loop of vertices on cube edges, keeping its orientation.
    Of all triangulations, the one with the best worst triangle (ratio of
    area and squared perimeter) is used. Edges between vertices on the same
    cube face are only allowed along the loop, otherwise the neighboring cube
    could use them too. Returns None if there is no such triangulation.
    """
    n = len(loop)
    points = np.array([position(e) for e in loop])

    def allowed(i, j):
        return (j - i) % n in (1, n - 1) or not _on_common_face(loop[i], loop[j])

    def quality(i, j, k):
        a, b, c = points[i], points[j], points[k]
        perimeter = np.linalg.norm(b - a) + np.linalg.norm(c - b) + np.linalg.norm(a - c)
        return np.linalg.norm(np.cross(b - a, c - a)) / perimeter ** 2

    # best[i][j]: the best worst quality and triangles of the polygon i..j,
    # closed by the edge (i, j)
    best: Dict[Tuple[int, int], Tuple[float, List[Tuple[int, int, int]]]] = {}
    for length in range(2, n):
        for i in range(n - length):
            j = i + length
            if not allowed(i, j):
                continue
            candidates = []
            for k in range(i + 1, j):
                left = best.get((i, k), (np.inf, [])) if k > i + 1 else (np.inf, [])
                right = best.get((k, j), (np.inf, [])) if j > k + 1 else (np.inf, [])
                if (k > i + 1 and (i, k) not in best) or (j > k + 1 and (k, j) not in best):
                    continue
                q = min(left[0], right[0], quality(i, k, j))
                candidates.append((q, left[1] + right[1] + [(i, k, j)]))
            if candidates:
                best[(i, j)] = max(candidates, key=lambda c: c[0])
    return best[(0, n - 1)][1] if (0, n - 1) in best else None


def _cube_case_triangles(case: int) -> List[Tuple[CubeEdge, CubeEdge, CubeEdge]]:
    """The triangles of the surface in a cube for a set of inside corners (bit
    c of case for corner c), as cube edges (pairs of corner indices) on which
    their vertices are. They are derived from the marching tetrahedra surface
    in the six tetrahedra of the cube: its boundary loops on the faces of the
    cube without the vertices on face diagonals are triangulated again, if
    needed with an extra vertex in the center of the cube (corner pair
    (0, 7)). Like the tetrahedra, neighboring cubes agree on how to split the
    faces between them, so that the surface stays closed. Triangles face
    outwards.
    """
    corner_index = {tuple(c): i for i, c in enumerate(_CUBE_CORNERS.tolist())}
    inside = [bool(case >> c & 1) for c in range(8)]

    def position(edge):
        return (_CUBE_CORNERS[edge[0]] + _CUBE_CORNERS[edge[1]]) / 2

    # The oriented triangles of all tetrahedra
    triangles: List[List[CubeEdge]] = []
    for tetrahedron in _TETRAHEDRA:
        corners = [corner_index[tuple(c)] for c in tetrahedron.tolist()]
        tet_inside = np.array([inside[c] for c in corners])
        tet_case = int(tet_inside @ np.array([1, 2, 4, 8]))
        if tet_case in (0, 15):
            continue
        direction = _CUBE_CORNERS[[c for c, i in zip(corners, tet_inside) if not i]].mean(axis=0) - \
                _CUBE_CORNERS[[c for c, i in zip(corners, tet_inside) if i]].mean(axis=0)
        for triangle in _CASE_TRIANGLES[tet_case]:
            edges = [cube_edge(corners[a], corners[b]) for a, b in triangle]
            p = [position(e) for e in edges]
            if np.dot(np.cross(p[1] - p[0], p[2] - p[0]), direction) < 0:
                edges = edges[::-1]
            triangles.append(edges)

    # Boundary half-edges are only used by one triangle.
    uses: Dict[Tuple[CubeEdge, CubeEdge], int] = {}
    for t in triangles:
        for i in range(3):
            key = (min(t[i], t[(i + 1) % 3]), max(t[i], t[(i + 1) % 3]))
            uses[key] = uses.get(key, 0) + 1
    following: Dict[CubeEdge, CubeEdge] = {}
    for t in triangles:
        for i in range(3):
            a, b = t[i], t[(i + 1) % 3]
            if uses[(min(a, b), max(a, b))] == 1:
                assert a not in following, f'Cube case {case} touches itself'
                following[a] = b

    result: List[Tuple[CubeEdge, CubeEdge, CubeEdge]] = []
    center_used = False
    while following:
        start = next(iter(following))
        loop = [start]
        while following[loop[-1]] != start:
            loop.append(following[loop[-1]])
        for v in loop:
            del following[v]
        # Only keep vertices on cube edges, the others are on face diagonals.
        loop = [e for e in loop if bin(e[0] ^ e[1]).count('1') == 1]
        assert len(loop) >= 3, f'Cube case {case} has a degenerate loop'
        loop_triangles = _triangulate_loop(loop, position)
        if loop_triangles is None:
            # A fan around the center of the cube, the midpoint of the
            # diagonal from corner 0 to 7, which only this loop of the cube
            # can use.
            assert not center_used, f'Cube case {case} needs more than one center'
            center_used = True
            result.extend(((0, 7), loop[i], loop[(i + 1) % len(loop)])
                          for i in range(len(loop)))
        else:
            result.extend((loop[i], loop[j], loop[k]) for i, j, k in loop_triangles)
    return result


@functools.lru_cache(maxsize=None)
def _cube_table() -> Tuple[np.ndarray, np.ndarray]:
    """For each cube case, its triangles as corner pairs (case x triangle x
    vertex x 2) and their number. Computed when first needed.
    """
    cases = [_cube_case_triangles(case) for case in range(256)]
    max_triangles = max(len(t) for t in cases)
    table = np.zeros((256, max_triangles, 3, 2), dtype=np.int64)
    counts = np.zeros(256, dtype=np.int64)
    for case, triangles in enumerate(cases):
        counts[case] = len(triangles)
        if triangles:
            table[case, :len(triangles)] = triangles
    return table, counts


def mask_to_mesh(mask: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """A closed, manifold surface mesh around the voxels of a mask with
    marching cubes: voxel centers are the corners of cubes, surface vertices
    are at the midpoints of cube edges between inside and outside voxels and
    in a few cases at cube centers (see _cube_case_triangles()). Vertex
    positions are in voxels of the mask (voxel centers are integer
    positions), triangles face outwards.
    """
    padded = np.pad(mask, 1).astype(np.uint8)
    shape = np.array(padded.shape)
    n = shape - 1
    cases = np.zeros(n, dtype=np.uint8)
    for c, (dx, dy, dz) in enumerate(_CUBE_CORNERS.tolist()):
        cases |= (padded[dx:dx + n[0], dy:dy + n[1], dz:dz + n[2]] << c).astype(np.uint8)
    cubes = np.argwhere((cases > 0) & (cases < 255))
    cube_cases = cases[cubes[:, 0], cubes[:, 1], cubes[:, 2]]
    del cases
    if len(cubes) == 0:
        return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64)

    # Triangles of all cubes as corner pairs, without the unused table rows
    table, counts = _cube_table()
    corner_pairs = table[cube_cases]
    used = np.arange(table.shape[1])[None, :] < counts[cube_cases][:, None]
    cube_index = np.broadcast_to(np.arange(len(cubes))[:, None], used.shape)[used]
    corner_pairs = corner_pairs[used]
    # The first corner of each edge and the axis it goes along, as edge keys
    # (see edge_points())
    start = cubes[cube_index][:, None, :] + _CUBE_CORNERS[corner_pairs[:, :, 0]]
    step = _CUBE_CORNERS[corner_pairs[:, :, 1]] - _CUBE_CORNERS[corner_pairs[:, :, 0]]
    index = np.ravel_multi_index(tuple(np.moveaxis(start, -1, 0)), tuple(shape))
    keys = index * 7 + (step[:, :, 0] + 2 * step[:, :, 1] + 4 * step[:, :, 2] - 1)

    unique_keys, faces = np.unique(keys, return_inverse=True)
    vertices = edge_points(unique_keys, shape) - 1
    return vertices, faces.reshape(-1, 3)


def edge_points(keys: np.ndarray, shape) -> np.ndarray:
    """Midpoints of grid edges, given as index of the first grid point * 7 +
    direction - 1, where direction has a bit per axis.
    """
    start = np.stack(np.unravel_index(keys // 7, shape), axis=-1)
    d = keys % 7 + 1
    step = np.stack([d & 1, (d >> 1) & 1, (d >> 2) & 1], axis=-1)
    return start + step / 2


def mask_convex_hull(mask: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """The convex hull of the voxels (as boxes) of a mask, in voxels of the
    mask. Only the first and last voxel of each row can be on it.
    """
    rows = np.any(mask, axis=0)
    y, z = np.nonzero(rows)
    first = np.argmax(mask[:, y, z], axis=0)
    last = mask.shape[0] - 1 - np.argmax(mask[::-1, y, z], axis=0)
    centers = np.concatenate([np.stack([first, y, z], axis=1),
                              np.stack([last, y, z], axis=1)])
    corners = np.array(list(itertools.product((-0.5, 0.5), repeat=3)))
    points = np.unique((centers[:, None, :] + corners[None, :, :]).reshape(-1, 3), axis=0)
    hull = trimesh.convex.convex_hull(points)
    return np.asarray(hull.vertices), np.asarray(hull.faces)


Vec3 = Tuple[float, float, float]


def _sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _length(a: Vec3) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def simplify_planar(vertices: np.ndarray, faces: np.ndarray, tolerance: float = 1e-6,
                    max_valence: int = 24) -> Tuple[np.ndarray, np.ndarray]:
    """Merge triangles in flat regions of a closed, manifold mesh without
    changing its shape, with half-edge collapses: a vertex whose triangles
    are all in one plane is merged into a neighbor, and a vertex on a straight
    edge between two flat regions into a neighbor on this edge, if all its
    other triangles stay in their plane, keep their orientation and the mesh
    stays manifold. Vertices aren't moved. Normals can differ by about this
    angle (radians). Vertices get at most max_valence triangles this way,
    which keeps the work per collapse small (and avoids very thin triangles).
    """
    positions: List[Vec3] = [tuple(p) for p in np.asarray(vertices, dtype=np.float64).tolist()]  # type: ignore
    face_list: List[Optional[Tuple[int, int, int]]] = \
            [(int(a), int(b), int(c)) for a, b, c in np.asarray(faces).tolist()]
    vertex_faces: List[Set[int]] = [set() for _ in range(len(positions))]
    for f, face in enumerate(face_list):
        for v in face:  # type: ignore
            vertex_faces[v].add(f)
    min_dot = math.cos(tolerance)

    def unit_normal(a: int, b: int, c: int) -> Tuple[Vec3, float]:
        pa = positions[a]
        n = _cross(_sub(positions[b], pa), _sub(positions[c], pa))
        length = _length(n)
        if length > 0:
            n = (n[0] / length, n[1] / length, n[2] / length)
        return n, length

    normal_list: List[Vec3] = [unit_normal(*face)[0] for face in face_list]  # type: ignore

    def try_collapse(v: int) -> Optional[List[int]]:
        ring_faces = vertex_faces[v]
        if len(ring_faces) < 3:
            return None
        following: Dict[int, Tuple[int, int]] = {}
        for f in ring_faces:
            a, b, c = face_list[f]  # type: ignore
            x, y = (b, c) if a == v else ((c, a) if b == v else (a, b))
            if x in following:
                return None
            following[x] = (y, f)
        # The ring around v: vertices x_i and faces (v, x_i, x_i+1)
        start = next(iter(following))
        ring, ring_face_order = [start], [following[start][1]]
        while following[ring[-1]][0] != start:
            ring.append(following[ring[-1]][0])
            ring_face_order.append(following[ring[-1]][1])
            if len(ring) > len(ring_faces):
                return None
        if len(ring) != len(ring_faces):
            return None

        normals = [normal_list[f] for f in ring_face_order]
        clusters = [0 if _dot(n, normals[0]) >= min_dot else 1 for n in normals]
        second = next((n for n, c in zip(normals, clusters) if c == 1), None)
        if second is not None and any(c == 1 and _dot(n, second) < min_dot
                                      for n, c in zip(normals, clusters)):
            return None
        n = len(ring)
        if second is None:
            # All triangles in one plane, any neighbor can be the target.
            targets = list(range(n))
        else:
            # Two planes that meet along a straight line through v: collapse
            # along this line.
            targets = [i for i in range(n) if clusters[i] != clusters[i - 1]]
            if len(targets) != 2:
                return None
            center = positions[v]
            da = _sub(positions[ring[targets[0]]], center)
            db = _sub(positions[ring[targets[1]]], center)
            if _dot(da, db) >= 0 or \
                    _length(_cross(da, db)) > tolerance * _length(da) * _length(db):
                return None

        ring_set = set(ring)
        # Merge into the neighbor with the fewest triangles first. The target
        # loses two triangles and gets the n - 2 others.
        targets = [i for i in targets if len(vertex_faces[ring[i]]) + n - 4 <= max_valence]
        targets.sort(key=lambda i: len(vertex_faces[ring[i]]))
        for i in targets:
            u = ring[i]
            # Link condition: u and v only share the two vertices opposite of
            # their edge.
            u_neighbors = {w for f in vertex_faces[u] for w in face_list[f]}  # type: ignore
            if (u_neighbors & ring_set) - {u} != {ring[i - 1], ring[(i + 1) % n]}:
                continue
            new_faces = []
            pu = positions[u]
            for k in range(n):
                x, y = ring[k], ring[(k + 1) % n]
                if u == x or u == y:
                    continue
                normal, length = unit_normal(u, x, y)
                # Same plane and orientation as before, not degenerate
                if _dot(normal, normals[k]) < min_dot or length <= tolerance * \
                        _length(_sub(positions[x], pu)) * _length(_sub(positions[y], pu)):
                    break
                new_faces.append((ring_face_order[k], (u, x, y), normal))
            else:
                for f in ring_faces:
                    for w in face_list[f]:  # type: ignore
                        if w != v:
                            vertex_faces[w].discard(f)
                    face_list[f] = None
                vertex_faces[v] = set()
                for f, face, normal in new_faces:
                    face_list[f] = face
                    normal_list[f] = normal
                    for w in face:
                        vertex_faces[w].add(f)
                return ring
        return None

    queue = collections.deque(range(len(positions)))
    queued = [True] * len(positions)
    while queue:
        v = queue.popleft()
        queued[v] = False
        changed = try_collapse(v)
        if changed:
            for x in changed:
                if not queued[x]:
                    queued[x] = True
                    queue.append(x)

    remaining = np.array([f for f in face_list if f is not None], dtype=np.int64).reshape(-1, 3)
    used, new_faces = np.unique(remaining, return_inverse=True)
    return np.asarray(vertices, dtype=np.float64)[used], new_faces.reshape(-1, 3)


class TooManyFacesError(ValueError):
    pass


def create_mesh(mask: np.ndarray, method: str = 'surface', smoothing: int = 0,
                max_faces: int = MAX_MESH_FACES, simplify: bool = False) -> trimesh.Trimesh:
    """A surface mesh or the convex hull of the voxels of a mask, in voxels of
    the mask. Surface meshes are smoothed with this many iterations of
    Taubin's filter, which keeps the volume, and with simplify, triangles in
    flat regions are merged afterwards (see simplify_planar()). Smoothing
    keeps the inner parts of flat regions flat.
    """
    if method == 'surface':
        vertices, faces = mask_to_mesh(mask)
        if len(faces) > max_faces:
            raise TooManyFacesError(f'The mesh would have {len(faces)} triangles, '
                                    f'more than {max_faces}. Please use a coarser '
                                    'scale level.')
        mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        if smoothing > 0:
            trimesh.smoothing.filter_taubin(mesh, iterations=smoothing)
        if simplify:
            vertices, faces = simplify_planar(mesh.vertices, mesh.faces)
            mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        return mesh
    if method == 'convexhull':
        vertices, faces = mask_convex_hull(mask)
        return trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    raise ValueError(f'Unknown method: {method}, use one of: {", ".join(MESH_METHODS)}')


def get_int_param(params, name: str, default: int, min_value: int = 0,
                  max_value: Optional[int] = None) -> int:
    value = params.get(name)
    if value in (None, ''):
        return default
    try:
        value = int(value)
    except ValueError:
        raise ValueError(f'Parameter "{name}" needs to be an integer')
    if value < min_value or (max_value is not None and value > max_value):
        raise ValueError(f'Parameter "{name}" needs to be between {min_value} '
                         f'and {max_value}' if max_value is not None else
                         f'Parameter "{name}" needs to be at least {min_value}')
    return value


def send_message(user_id: int, title: str, text: str) -> None:
    """Store a message for a user and let their clients know."""
    message = Message.objects.create(user_id=user_id, title=title, text=text,
                                     action='', read=False)
    notify_user(user_id, message.id, message.title)


def notify_writable_stack_changed(user_id: int, project_id: int,
                                  writable_stack_id: int, deleted: bool = False) -> None:
    """Let the clients of a user know that a writable stack changed, e.g. to
    update their lists of painting layers.
    """
    try:
        msg_user(user_id, 'writable-stack-changed', {
            'project_id': int(project_id),
            'writable_stack_id': int(writable_stack_id),
            'deleted': deleted,
        })
    except Exception as e:
        logger.error('Could not send async message to user')
        logger.exception(e)


def make_rasters(link: ProjectStack, volume_ids: Sequence[int]) -> Tuple[List[Raster], Dict[int, Any]]:
    """Rasters (in the order of the volume IDs) and data of volumes."""
    volumes = get_volume_data(link.project_id, list(volume_ids))
    missing = [v for v in volume_ids if v not in volumes]
    if missing:
        raise ValueError(f'Unknown volumes: {", ".join(map(str, missing))}')
    stack = link.stack
    dims = np.array([stack.dimension.x, stack.dimension.y, stack.dimension.z])
    rasters = []
    for volume_id in volume_ids:
        v = volumes[volume_id]
        vertices = project_to_stack(link, np.array(v['vertices'], dtype=np.float64).reshape(-1, 3))
        faces = np.array(v['faces'], dtype=np.int64).reshape(-1, 3)
        rasters.append(Raster(vertices, faces, dims))
    return rasters, volumes


def raster_voxels(rasters: Sequence[Raster]) -> int:
    """The number of voxels in the bounding box of rasters."""
    non_empty = [r for r in rasters if not r.is_empty()]
    if not non_empty:
        return 0
    lo = np.min([r.min for r in non_empty], axis=0)
    hi = np.max([r.max for r in non_empty], axis=0)
    return int(np.prod(hi - lo))


def rasterize_writable_stack(writable_stack: WritableStack,
                             rasters: Optional[List[Raster]] = None) -> List[int]:
    """Rasterize the volumes in the "source_volumes" metadata of a new
    writable stack into it. Returns the number of voxels of each volume.
    """
    sources = writable_stack.metadata['source_volumes']
    if rasters is None:
        link = get_xy_project_stack(writable_stack.project_id, writable_stack.stack_id)
        rasters, _ = make_rasters(link, [s['volume_id'] for s in sources])
    dtype = writable_stack.metadata.get('dtype', 'uint32')
    values = [parse_label_value(s['label'], dtype) for s in sources]
    root = get_writable_stack_path(writable_stack.path)
    volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
    return rasterize_volumes(volume, rasters, values)


def finish_writable_stack(writable_stack_id: int, counts: Sequence[int]) -> Optional[WritableStack]:
    """Store the voxel counts of a rasterized writable stack and mark it as
    complete. Returns None if it was deleted in the meantime.
    """
    with transaction.atomic():
        writable_stack = WritableStack.objects.select_for_update() \
                .filter(pk=writable_stack_id).first()
        if writable_stack is None:
            return None
        for source, count in zip(writable_stack.metadata['source_volumes'], counts):
            source['n_voxels'] = int(count)
        writable_stack.metadata.pop('status', None)
        writable_stack.metadata['last_update_time'] = \
                datetime.datetime.now(tz=datetime.timezone.utc).isoformat()
        writable_stack.save()
    return writable_stack


def delete_writable_stack(writable_stack_id: int, user_id: int) -> None:
    """Delete a writable stack that couldn't be created, with its data and
    the labels created for it.
    """
    with transaction.atomic():
        writable_stack = WritableStack.objects.filter(pk=writable_stack_id).first()
        if writable_stack is None:
            return
        record_action(user_id, 'writablestacks.from_volumes', writable_stack.project_id)
        if writable_stack.metadata.get('type') == 'label':
            label_ids = [int(s['label']) for s in writable_stack.metadata.get('source_volumes', [])]
            ClassInstance.objects.filter(id__in=label_ids, user_id=user_id,
                    class_column__class_name='volumelabel').delete()
        path = writable_stack.path
        writable_stack.delete()
    root = os.path.realpath(get_writable_stack_path(path))
    base_path = os.path.realpath(get_writable_stack_path(''))
    if path and root.startswith(base_path + os.sep):
        shutil.rmtree(root, ignore_errors=True)


@shared_task()
def rasterize_writable_stack_task(writable_stack_id: int, user_id: int) -> str:
    """Rasterize the volumes of a writable stack that was created by
    volumes_to_writable_stacks() as Celery task. The user gets a message when
    it is done. If it fails, the writable stack is deleted.
    """
    writable_stack = WritableStack.objects.filter(pk=writable_stack_id).first()
    if writable_stack is None:
        return 'The painting layer was deleted'
    project_id = writable_stack.project_id
    name = writable_stack.name
    try:
        counts = rasterize_writable_stack(writable_stack)
    except Exception as e:
        logger.exception(e)
        delete_writable_stack(writable_stack_id, user_id)
        send_message(user_id, 'Painting layer could not be created',
                     f'The painting layer "{escape(name)}" could not be created '
                     f'from volumes: {escape(str(e))}')
        notify_writable_stack_changed(user_id, project_id, writable_stack_id, deleted=True)
        return f'Error: {e}'

    if finish_writable_stack(writable_stack_id, counts) is None:
        return 'The painting layer was deleted'
    send_message(user_id, 'Painting layer created',
                 f'{len(counts)} volume(s) are rasterized into the painting layer '
                 f'"{escape(name)}".')
    notify_writable_stack_changed(user_id, project_id, writable_stack_id)
    return f'Rasterized {sum(counts)} voxels'


@transaction.non_atomic_requests
@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def volumes_to_writable_stacks(request:HttpRequest, project_id) -> JsonResponse:
    """Rasterize volumes into new painting layers (writable stacks) of a
    reference stack, each volume with its own label.

    Voxels whose center is inside a volume get its label, on scale level zero,
    and all other scale levels are computed from it like for painting. Where
    volumes overlap, later volumes win. Label volumes get a new label in the
    label space of the stack for each volume, named after it. Raw volumes get
    labels 1, 2, ... with the names of the volumes. Volumes that aren't
    closed (watertight) can give wrong results. The volumes, their labels and
    voxel counts are stored as "source_volumes" in the metadata.

    If the bounding box of the volumes has more than
    WRITABLE_STACK_SYNC_EXPORT_VOXELS voxels, the painting layers are
    rasterized by Celery tasks ("background" is true then). Until a task is
    done, a painting layer has the "status" "rasterizing" in its metadata and
    its data can't be changed. The user gets a message when it is done, and
    the painting layer is deleted if it fails.

    Returns the new painting layers ("writable_stacks"), whether they are
    rasterized in the "background" and for each volume its "label" (as
    string), the "writable_stack_id" and the number of voxels inside it
    ("n_voxels", null in the background).
    ---
    parameters:
    - name: project_id
      description: Project of the volumes
      type: integer
      paramType: path
      required: true
    - name: volume_ids
      description: The volumes to rasterize
      type: array
      items:
        type: integer
      paramType: form
      required: true
    - name: stack_id
      description: The reference stack of the new painting layers (XY orientation)
      type: integer
      paramType: form
      required: true
    - name: name
      description: |
        Name of the new painting layer. With one painting layer per volume,
        the volume names are appended.
      type: string
      paramType: form
      required: true
    - name: type
      description: Volume type of the painting layers, "label" (default) or "raw"
      type: string
      paramType: form
      required: false
    - name: separate
      description: Create one painting layer per volume (default false).
      type: boolean
      paramType: form
      required: false
    - name: block_size
      description: |
        The N5 block size of the new painting layers, three integers between 1
        and 1024 (default [256, 256, 1]).
      type: array
      items:
        type: integer
      paramType: form
      required: false
    """
    if not n5_writing_enabled:
        raise ConfigurationError('N5 writing is not enabled, dependency pyn5 missing')

    project = get_object_or_404(Project, pk=project_id)
    volume_ids = get_request_list(request.POST, 'volume_ids', map_fn=int)
    if not volume_ids:
        raise ValueError('Need at least one volume ID in "volume_ids"')
    if len(set(volume_ids)) != len(volume_ids):
        raise ValueError('Volumes can only be listed once')
    stack_id = request.POST.get('stack_id')
    if stack_id is None:
        raise ValueError('Need parameter "stack_id"')
    link = get_xy_project_stack(project.id, int(stack_id))
    stack: Stack = link.stack
    name = request.POST.get('name')
    if not name:
        raise ValueError('Need parameter "name"')
    volume_type = request.POST.get('type') or 'label'
    if volume_type not in ('label', 'raw'):
        raise ValueError('The type needs to be "label" or "raw"')
    separate = get_request_bool(request.POST, 'separate', False)
    block_size = get_request_list(request.POST, 'block_size', map_fn=int)

    rasters, volumes = make_rasters(link, volume_ids)
    max_voxels = getattr(settings, 'WRITABLE_STACK_MAX_EXPORT_VOXELS',
                         DEFAULT_MAX_EXPORT_VOXELS)
    sync_voxels = getattr(settings, 'WRITABLE_STACK_SYNC_EXPORT_VOXELS',
                          DEFAULT_SYNC_EXPORT_VOXELS)
    groups = [[i] for i in range(len(volume_ids))] if separate else \
            [list(range(len(volume_ids)))]
    group_voxels = [raster_voxels([rasters[i] for i in group]) for group in groups]
    for n_voxels in group_voxels:
        if n_voxels > max_voxels:
            raise ValueError(f'The bounding box of the volumes has {n_voxels} '
                             f'voxels on scale level zero, at most {max_voxels} '
                             'can be rasterized')
    background = sum(group_voxels) > sync_voxels

    writable_stacks = []
    with transaction.atomic():
        record_action(request.user.id, 'writablestacks.from_volumes', project.id)
        for group in groups:
            if separate:
                layer_name = f'{name} {volumes[volume_ids[group[0]]]["name"]}'
            else:
                layer_name = name
            if volume_type == 'label':
                labels: List[Dict[str, Any]] = []
                values = []
                for i in group:
                    label, _ = add_label(project.id, stack, request.user,
                                         volumes[volume_ids[i]]['name'])
                    values.append(label.id)
                dtype = 'uint64' if max(values) > np.iinfo(np.uint32).max else 'uint32'
            else:
                if len(group) >= 2**16:
                    raise ValueError('Raw volumes can have at most 65535 labels')
                dtype = 'uint8' if len(group) < 2**8 else 'uint16'
                values = list(range(1, len(group) + 1))
                labels = [{
                    'value': str(value),
                    'name': volumes[volume_ids[i]]['name'],
                    'color': DEFAULT_LABEL_COLORS[n % len(DEFAULT_LABEL_COLORS)],
                } for n, (i, value) in enumerate(zip(group, values))]

            metadata: Dict[str, Any] = {'type': volume_type, 'dtype': dtype, 'labels': labels}
            if block_size:
                metadata['block_size'] = block_size
            writable_stack = create_writable_stack(request.user, project, stack,
                                                   layer_name, metadata)
            writable_stack.metadata['source_volumes'] = [{
                'volume_id': volume_ids[i],
                'name': volumes[volume_ids[i]]['name'],
                'label': str(value),
            } for i, value in zip(group, values)]
            if background:
                writable_stack.metadata['status'] = STATUS_RASTERIZING
            writable_stack.save()
            writable_stacks.append((writable_stack, group))

    # The painting layers exist now, also for other processes.
    try:
        if background:
            for writable_stack, _ in writable_stacks:
                # Fail right away without broker, instead of retrying.
                rasterize_writable_stack_task.apply_async(
                        (writable_stack.id, request.user.id), retry=False)
        else:
            for writable_stack, group in writable_stacks:
                counts = rasterize_writable_stack(writable_stack, [rasters[i] for i in group])
                finish_writable_stack(writable_stack.id, counts)
    except BaseException as e:
        for writable_stack, _ in writable_stacks:
            delete_writable_stack(writable_stack.id, request.user.id)
        if background and not isinstance(e, (KeyboardInterrupt, SystemExit)):
            logger.exception(e)
            raise ConfigurationError('The volumes are too big to be rasterized '
                    'right away, but background tasks (Celery) aren\'t available: '
                    f'{e}')
        raise

    result_writable_stacks = []
    result_volumes = []
    for writable_stack, _ in writable_stacks:
        writable_stack.refresh_from_db()
        result_writable_stacks.append(writable_stack_info(writable_stack, request.user))
        for source in writable_stack.metadata['source_volumes']:
            result_volumes.append({
                'volume_id': source['volume_id'],
                'writable_stack_id': writable_stack.id,
                'label': source['label'],
                'n_voxels': source.get('n_voxels'),
            })
    return JsonResponse({
        'writable_stacks': result_writable_stacks,
        'background': background,
        'volumes': result_volumes,
    })


def parse_mesh_options(params, dtype: str, n_levels: int) -> Dict[str, Any]:
    """The options of painting_layer_mesh() from request parameters, see
    writable_stack_mesh().
    """
    label = params.get('label')
    method = params.get('method') or 'surface'
    if method not in MESH_METHODS:
        raise ValueError(f'Unknown method: {method}, use one of: {", ".join(MESH_METHODS)}')
    fill_holes = params.get('fill_holes') or 'none'
    if fill_holes not in FILL_HOLES_MODES:
        raise ValueError(f'Unknown hole filling mode: {fill_holes}, use one of: '
                         f'{", ".join(FILL_HOLES_MODES)}')
    scale_level = None if params.get('scale_level') in (None, '', 'auto') else \
            get_int_param(params, 'scale_level', 0, 0, n_levels - 1)
    return {
        'label': parse_label_value(label, dtype) if label not in (None, '') else None,
        'scale_level': scale_level,
        'method': method,
        'closing': get_int_param(params, 'closing', 0, 0, 20),
        'fill_holes': fill_holes,
        'largest_only': bool(get_request_bool(params, 'largest_only', False)),
        'min_size': get_int_param(params, 'min_size', 0, 0),
        'smoothing': get_int_param(params, 'smoothing', 0, 0, 100),
        'simplify': bool(get_request_bool(params, 'simplify', True)),
    }


def painting_layer_mesh(volume: LabelVolume, link: ProjectStack,
                        options: Dict[str, Any], max_voxels: int, auto_voxels: int,
                        auto_faces: int) -> Dict[str, Any]:
    """Create a mesh from a painting layer with the options of
    parse_mesh_options(). Without scale level, the finest one with at most
    auto_voxels voxels whose mesh has at most auto_faces triangles is used.
    Returns the "mesh" in project coordinates (None without voxels), the
    "scale_level", "n_voxels", "n_objects" and "n_kept_objects".
    """
    scale_level = options['scale_level']
    auto = scale_level is None
    if auto:
        scale_level = choose_scale_level(volume, min(auto_voxels, max_voxels))

    while True:
        mask, offset = read_label_mask(volume, scale_level, options['label'], max_voxels)
        mask, clean_offset, stats = clean_mask(mask, options['closing'],
                options['fill_holes'], options['largest_only'], options['min_size'])
        offset = offset + clean_offset
        # Automatically chosen scale levels shouldn't give huge meshes.
        coarser = auto and scale_level < len(volume.levels) - 1
        try:
            mesh = create_mesh(mask, options['method'], options['smoothing'],
                               min(auto_faces, MAX_MESH_FACES) if coarser else MAX_MESH_FACES,
                               options.get('simplify', False)) \
                    if mask.size else None
            break
        except TooManyFacesError:
            if not coarser:
                raise
            scale_level += 1

    result: Dict[str, Any] = {
        'mesh': None,
        'scale_level': scale_level,
        'n_voxels': int(np.count_nonzero(mask)),
        'n_objects': stats['n_objects'],
        'n_kept_objects': stats['n_kept_objects'],
    }
    if mesh is not None:
        factors = volume.levels[scale_level].factors
        result['mesh'] = trimesh.Trimesh(
                vertices=stack_to_project(link, level_to_stack(mesh.vertices + offset, factors)),
                faces=mesh.faces, process=False)
    return result


@api_view(['GET'])
@requires_user_role([UserRole.Browse, UserRole.Annotate])
def writable_stack_mesh(request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
    """Create a triangle mesh from the voxels of a label of a painting layer
    (writable stack), e.g. to store it as volume. Its owner and users it is
    shared with can do this. Changes that haven't been saved yet aren't
    considered.

    Returns the "mesh" ([vertices, faces], in project coordinates), the used
    "scale_level", the number of voxels ("n_voxels") and objects
    ("n_objects", "n_kept_objects") and whether the mesh is "watertight".
    Without voxels, the mesh is empty.
    ---
    parameters:
    - name: label
      description: Only use voxels with this label (default any label)
      type: string
      paramType: query
      required: false
    - name: scale_level
      description: |
        Scale level to use. By default, the finest scale level whose painted
        part has at most 2^23 voxels and whose surface mesh has at most
        250,000 triangles.
      type: integer
      paramType: query
      required: false
    - name: method
      description: |
        "surface" (default) for a closed surface around the voxels
        (marching cubes on voxel centers), "convexhull" for their convex
        hull.
      type: string
      paramType: query
      required: false
    - name: closing
      description: |
        Close gaps of up to about twice this many voxels with a morphological
        closing before (default 0).
      type: integer
      paramType: query
      required: false
    - name: fill_holes
      description: |
        "none" (default), "3d" to fill cavities enclosed in 3D or "section"
        to fill holes enclosed in each section.
      type: string
      paramType: query
      required: false
    - name: largest_only
      description: Only use the largest object (26-connected voxels, default false)
      type: boolean
      paramType: query
      required: false
    - name: min_size
      description: Only use objects with at least this many voxels (default 0)
      type: integer
      paramType: query
      required: false
    - name: smoothing
      description: Iterations of Taubin smoothing of surface meshes (default 0)
      type: integer
      paramType: query
      required: false
    - name: simplify
      description: |
        Merge triangles of surface meshes in flat regions, without changing
        the shape (default true).
      type: boolean
      paramType: query
      required: false
    """
    writable_stack = get_readable_writable_stack(request.user, project_id,
                                                 writable_stack_id)
    link = get_xy_project_stack(project_id, writable_stack.stack_id)
    root = get_writable_stack_path(writable_stack.path)
    volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
    options = parse_mesh_options(request.GET, writable_stack.metadata.get('dtype', 'uint32'),
                                 len(volume.levels))
    max_voxels = getattr(settings, 'WRITABLE_STACK_MAX_MESH_VOXELS',
                         DEFAULT_MAX_MESH_VOXELS)
    result = painting_layer_mesh(volume, link, options, max_voxels,
                                 AUTO_MESH_VOXELS, AUTO_MESH_FACES)
    mesh = result.pop('mesh')
    result['mesh'] = [np.asarray(mesh.vertices).tolist(), np.asarray(mesh.faces).tolist()] \
            if mesh is not None else [[], []]
    result['watertight'] = bool(mesh.is_watertight) if mesh is not None else False
    return JsonResponse(result)


@shared_task()
def create_mesh_volume_task(project_id: int, user_id: int, writable_stack_id: int,
                            options: Dict[str, Any], name: str, comment: str) -> str:
    """Create a mesh from a painting layer with the options of
    parse_mesh_options() and store it as volume, as Celery task. The user
    gets a message when it is done.
    """
    try:
        writable_stack = WritableStack.objects.get(pk=writable_stack_id)
        link = get_xy_project_stack(project_id, writable_stack.stack_id)
        root = get_writable_stack_path(writable_stack.path)
        volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
        max_voxels = getattr(settings, 'WRITABLE_STACK_MAX_BACKGROUND_MESH_VOXELS',
                             DEFAULT_MAX_BACKGROUND_MESH_VOXELS)
        result = painting_layer_mesh(volume, link, options, max_voxels,
                                     max_voxels, MAX_MESH_FACES)
        mesh = result['mesh']
        if mesh is None:
            raise ValueError('No painted voxels found' if result['n_objects'] == 0
                             else 'All objects were filtered out')
        with transaction.atomic():
            record_action(user_id, 'volumes.create', project_id)
            volume_id = TriangleMeshVolume(project_id, user_id, {
                'type': 'trimesh',
                'title': name,
                'comment': comment,
                'mesh': [np.asarray(mesh.vertices).tolist(), np.asarray(mesh.faces).tolist()],
            }).save()
    except Exception as e:
        logger.exception(e)
        send_message(user_id, 'Volume could not be created',
                     f'The volume "{escape(name)}" could not be created from a '
                     f'painting layer: {escape(str(e))}')
        return f'Error: {e}'

    send_message(user_id, 'Volume created',
                 f'The volume "{escape(name)}" (ID {volume_id}) was created from '
                 f'{result["n_voxels"]} voxels of scale level {result["scale_level"]} '
                 f'of the painting layer "{escape(writable_stack.name)}", with '
                 f'{len(mesh.faces)} triangles.')
    return f'Created volume {volume_id}'


@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def writable_stack_mesh_volume(request:HttpRequest, project_id, writable_stack_id) -> JsonResponse:
    """Create a volume from the voxels of a label of a painting layer
    (writable stack) in the background, as Celery task. The options are the
    ones of the mesh API (GET .../mesh), but more voxels can be used
    (WRITABLE_STACK_MAX_BACKGROUND_MESH_VOXELS) and without scale level, the
    finest one with at most 2,000,000 triangles is used. The user gets a
    message when the volume is created.
    ---
    parameters:
    - name: name
      description: Name of the new volume
      type: string
      paramType: form
      required: true
    - name: comment
      description: Comment of the new volume
      type: string
      paramType: form
      required: false
    """
    writable_stack = get_readable_writable_stack(request.user, project_id,
                                                 writable_stack_id)
    get_xy_project_stack(project_id, writable_stack.stack_id)
    root = get_writable_stack_path(writable_stack.path)
    volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
    options = parse_mesh_options(request.POST, writable_stack.metadata.get('dtype', 'uint32'),
                                 len(volume.levels))
    name = request.POST.get('name')
    if not name:
        raise ValueError('Need parameter "name"')
    comment = request.POST.get('comment') or ''
    try:
        create_mesh_volume_task.apply_async((int(project_id), request.user.id,
                writable_stack.id, options, name, comment), retry=False)
    except Exception as e:
        logger.exception(e)
        raise ConfigurationError('Background tasks (Celery) aren\'t available: '
                                 f'{e}')
    return JsonResponse({'queued': True})
