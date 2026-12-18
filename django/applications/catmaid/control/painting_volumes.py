# -*- coding: utf-8 -*-
"""Conversion between volumes (triangle meshes, see catmaid.control.volume)
and painting layers (writable stacks, see catmaid.control.writable_stack).

Volumes are rasterized into new painting layers, each volume with its own
label. The other way around, the voxels of a label of a painting layer become
a volume: a surface mesh (marching cubes) or their convex hull.

Coordinates: voxel i of scale level zero covers [i, i + 1) in stack
coordinates along X and Y, section k is at stack coordinate k. Voxels are
inside a volume if their center (i + 0.5, j + 0.5, k) is.
"""

import functools
import itertools
import math
import shutil
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy import ndimage
import trimesh

from django.conf import settings
from django.db import transaction
from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404

from rest_framework.decorators import api_view

from catmaid.control.authentication import requires_user_role
from catmaid.control.common import ConfigurationError, get_request_bool, get_request_list
from catmaid.control.label_space import add_label
from catmaid.control.volume import get_volume_data
from catmaid.control.writable_stack import (DEFAULT_DATASET,
        DEFAULT_LABEL_COLORS, LabelVolume, create_writable_stack,
        decode_n5_block, get_readable_writable_stack, get_writable_stack_path,
        label_mode, n5_writing_enabled, parse_label_value, read_locked,
        writable_stack_info)
from catmaid.models import Project, ProjectStack, Stack, UserRole


# Volumes are rasterized on scale level zero. At most this many voxels of it
# can be in the bounding box of the exported volumes.
DEFAULT_MAX_EXPORT_VOXELS = 2**30
# Meshes are created from at most this many voxels (the bounding box of the
# painted blocks on the used scale level).
DEFAULT_MAX_MESH_VOXELS = 2**27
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


class TooManyFacesError(ValueError):
    pass


def create_mesh(mask: np.ndarray, method: str = 'surface', smoothing: int = 0,
                max_faces: int = MAX_MESH_FACES) -> trimesh.Trimesh:
    """A surface mesh or the convex hull of the voxels of a mask, in voxels of
    the mask. Surface meshes are smoothed with this many iterations of
    Taubin's filter, which keeps the volume.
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
    closed (watertight) can give wrong results.

    Returns the new painting layers ("writable_stacks") and for each volume
    its "label" (as string), the "writable_stack_id" and the number of voxels
    inside it ("n_voxels").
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

    volumes = get_volume_data(project.id, volume_ids)
    missing = [v for v in volume_ids if v not in volumes]
    if missing:
        raise ValueError(f'Unknown volumes: {", ".join(map(str, missing))}')

    dims = np.array([stack.dimension.x, stack.dimension.y, stack.dimension.z])
    rasters = []
    for volume_id in volume_ids:
        v = volumes[volume_id]
        vertices = project_to_stack(link, np.array(v['vertices'], dtype=np.float64).reshape(-1, 3))
        faces = np.array(v['faces'], dtype=np.int64).reshape(-1, 3)
        rasters.append(Raster(vertices, faces, dims))

    max_voxels = getattr(settings, 'WRITABLE_STACK_MAX_EXPORT_VOXELS',
                         DEFAULT_MAX_EXPORT_VOXELS)
    groups = [[i] for i in range(len(volume_ids))] if separate else \
            [list(range(len(volume_ids)))]
    for group in groups:
        non_empty = [rasters[i] for i in group if not rasters[i].is_empty()]
        if not non_empty:
            continue
        lo = np.min([r.min for r in non_empty], axis=0)
        hi = np.max([r.max for r in non_empty], axis=0)
        n_voxels = int(np.prod(hi - lo))
        if n_voxels > max_voxels:
            raise ValueError(f'The bounding box of the volumes has {n_voxels} '
                             f'voxels on scale level zero, at most {max_voxels} '
                             'can be rasterized')

    created_paths = []
    result_volumes = []
    writable_stacks = []
    try:
        with transaction.atomic():
            for group in groups:
                if separate:
                    layer_name = f'{name} {volumes[volume_ids[group[0]]]["name"]}'
                else:
                    layer_name = name
                if volume_type == 'label':
                    dtype = 'uint32'
                    labels: List[Dict[str, Any]] = []
                    values = []
                    for i in group:
                        label, _ = add_label(project.id, stack, request.user,
                                             volumes[volume_ids[i]]['name'])
                        values.append(label.id)
                    if max(values) > np.iinfo(np.uint32).max:
                        dtype = 'uint64'
                else:
                    dtype = 'uint8' if len(group) < 2**8 else 'uint16'
                    if len(group) >= 2**16:
                        raise ValueError('Raw volumes can have at most 65535 labels')
                    values = list(range(1, len(group) + 1))
                    labels = [{
                        'value': str(value),
                        'name': volumes[volume_ids[i]]['name'],
                        'color': DEFAULT_LABEL_COLORS[n % len(DEFAULT_LABEL_COLORS)],
                    } for n, (i, value) in enumerate(zip(group, values))]

                writable_stack = create_writable_stack(request.user, project, stack,
                        layer_name, {'type': volume_type, 'dtype': dtype, 'labels': labels})
                root = get_writable_stack_path(writable_stack.path)
                created_paths.append(root)
                volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
                counts = rasterize_volumes(volume, [rasters[i] for i in group], values)
                writable_stacks.append(writable_stack)
                for i, value, count in zip(group, values, counts):
                    result_volumes.append({
                        'volume_id': volume_ids[i],
                        'writable_stack_id': writable_stack.id,
                        'label': str(value),
                        'n_voxels': count,
                    })
    except BaseException:
        for path in created_paths:
            shutil.rmtree(path, ignore_errors=True)
        raise

    return JsonResponse({
        'writable_stacks': [writable_stack_info(ws, request.user) for ws in writable_stacks],
        'volumes': result_volumes,
    })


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
    """
    writable_stack = get_readable_writable_stack(request.user, project_id,
                                                 writable_stack_id)
    link = get_xy_project_stack(project_id, writable_stack.stack_id)
    params = request.GET

    label = params.get('label')
    dtype = writable_stack.metadata.get('dtype', 'uint32')
    label = parse_label_value(label, dtype) if label not in (None, '') else None
    method = params.get('method') or 'surface'
    if method not in MESH_METHODS:
        raise ValueError(f'Unknown method: {method}, use one of: {", ".join(MESH_METHODS)}')
    fill_holes = params.get('fill_holes') or 'none'
    if fill_holes not in FILL_HOLES_MODES:
        raise ValueError(f'Unknown hole filling mode: {fill_holes}, use one of: '
                         f'{", ".join(FILL_HOLES_MODES)}')
    closing = get_int_param(params, 'closing', 0, 0, 20)
    smoothing = get_int_param(params, 'smoothing', 0, 0, 100)
    min_size = get_int_param(params, 'min_size', 0, 0)
    largest_only = get_request_bool(params, 'largest_only', False)

    root = get_writable_stack_path(writable_stack.path)
    volume = LabelVolume(root, writable_stack.metadata.get('dataset', DEFAULT_DATASET))
    max_voxels = getattr(settings, 'WRITABLE_STACK_MAX_MESH_VOXELS',
                         DEFAULT_MAX_MESH_VOXELS)
    scale_level = params.get('scale_level')
    auto = scale_level in (None, '', 'auto')
    if auto:
        scale_level = choose_scale_level(volume, min(AUTO_MESH_VOXELS, max_voxels))
    else:
        scale_level = get_int_param(params, 'scale_level', 0, 0, len(volume.levels) - 1)

    while True:
        mask, offset = read_label_mask(volume, scale_level, label, max_voxels)
        mask, clean_offset, stats = clean_mask(mask, closing, fill_holes,
                                               largest_only, min_size)
        offset = offset + clean_offset
        # Automatically chosen scale levels shouldn't give huge meshes.
        coarser = auto and scale_level < len(volume.levels) - 1
        try:
            mesh = create_mesh(mask, method, smoothing, AUTO_MESH_FACES if coarser
                               else MAX_MESH_FACES) if mask.size else None
            break
        except TooManyFacesError:
            if not coarser:
                raise
            scale_level += 1

    vertices: List[List[float]] = []
    faces: List[List[int]] = []
    watertight = False
    if mesh is not None:
        factors = volume.levels[scale_level].factors
        points = stack_to_project(link, level_to_stack(mesh.vertices + offset, factors))
        vertices = points.tolist()
        faces = np.asarray(mesh.faces).tolist()
        watertight = bool(mesh.is_watertight)

    return JsonResponse({
        'mesh': [vertices, faces],
        'scale_level': scale_level,
        'n_voxels': int(np.count_nonzero(mask)),
        'n_objects': stats['n_objects'],
        'n_kept_objects': stats['n_kept_objects'],
        'watertight': watertight,
    })
