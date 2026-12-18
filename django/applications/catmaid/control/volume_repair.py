# -*- coding: utf-8 -*-
"""Repair of volumes (triangle meshes) that aren't closed, e.g. imported ones,
so that inside/outside tests work. A local repair is tried first, it keeps the
mesh where it is fine: duplicate vertices are merged, degenerate and duplicate
triangles removed, the orientation of triangles fixed and holes with a simple
boundary closed. If the mesh still isn't closed, it is rebuilt from voxels:
voxels inside the old mesh (majority of three ray directions, so that holes
only affect the rays through them) get a new surface (marching cubes, see
catmaid.control.painting_volumes).
"""

import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import trimesh

from django.db import connection, transaction
from django.http import HttpRequest, JsonResponse

from rest_framework.decorators import api_view

from catmaid.control.authentication import (PermissionError,
        requires_user_role, user_can_edit)
from catmaid.control.common import get_request_bool, get_request_list
from catmaid.control.painting_volumes import (MAX_MESH_FACES, Raster,
        create_mesh, get_int_param, inside_region)
from catmaid.control.volume import TriangleMeshVolume, get_volume_data
from catmaid.history import record_action
from catmaid.models import UserRole, Volume


# Without voxel size, volumes are rebuilt with this many voxels in their
# bounding box. With a voxel size, at most MAX_REPAIR_VOXELS can be used.
AUTO_REPAIR_VOXELS = 2**22
MAX_REPAIR_VOXELS = 2**26

REPAIR_MODES = ('replace', 'copy')


def check_mesh(vertices, faces) -> Dict[str, Any]:
    """Number of triangles, edges that border a hole ("n_open_edges") or are
    shared by more than two triangles ("n_non_manifold_edges"), and whether
    the mesh is closed: each edge is shared by exactly two consistently
    oriented triangles and the volume is positive.
    """
    faces = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if len(faces) == 0:
        return {'n_faces': 0, 'n_open_edges': 0, 'n_non_manifold_edges': 0, 'closed': False}
    edges = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    n_open = int(np.count_nonzero(counts == 1))
    n_non_manifold = int(np.count_nonzero(counts > 2))
    closed = n_open == 0 and n_non_manifold == 0
    if closed:
        mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        closed = bool(mesh.is_winding_consistent and mesh.volume > 0)
    return {
        'n_faces': int(len(faces)),
        'n_open_edges': n_open,
        'n_non_manifold_edges': n_non_manifold,
        'closed': closed,
    }


def fill_boundary_loops(vertices: np.ndarray, faces: np.ndarray) -> Tuple[np.ndarray, np.ndarray, int]:
    """Close holes whose boundary is a simple loop: triangles with one hole
    edge each get a new triangle, bigger holes a fan around their centroid.
    Holes with boundaries that touch themselves are left alone. Returns the
    new vertices, faces and the number of closed holes.
    """
    half_edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    _, inverse, counts = np.unique(np.sort(half_edges, axis=1), axis=0,
                                   return_inverse=True, return_counts=True)
    boundary = half_edges[counts[inverse.reshape(-1)] == 1]
    following: Dict[int, int] = {}
    starts = set()
    for a, b in boundary.tolist():
        if a in following:
            # Not a simple loop
            starts.add(a)
        following[a] = b
    new_vertices = [vertices]
    new_faces = [faces]
    n_vertices = len(vertices)
    n_holes = 0
    visited = set()
    for start in list(following.keys()):
        if start in visited:
            continue
        loop = [start]
        visited.add(start)
        simple = start not in starts
        while True:
            nxt = following.get(loop[-1])
            if nxt is None:
                simple = False
                break
            if nxt == start:
                break
            if nxt in visited or nxt in starts:
                simple = False
                break
            loop.append(nxt)
            visited.add(nxt)
        if not simple or len(loop) < 3:
            continue
        # The hole is to the right of the boundary half-edges, new triangles
        # use them in the other direction.
        if len(loop) == 3:
            new_faces.append(np.array([[loop[2], loop[1], loop[0]]]))
        else:
            centroid = vertices[loop].mean(axis=0)
            new_vertices.append(centroid[None, :])
            c = n_vertices
            n_vertices += 1
            new_faces.append(np.array([[loop[(i + 1) % len(loop)], loop[i], c]
                                       for i in range(len(loop))]))
        n_holes += 1
    return np.concatenate(new_vertices), np.concatenate(new_faces).astype(np.int64), n_holes


def repair_locally(vertices, faces) -> Tuple[trimesh.Trimesh, int]:
    """Merge duplicate vertices, remove degenerate and duplicate triangles,
    fix their orientation and close holes with a simple boundary. Returns the
    mesh and the number of closed holes.
    """
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=True, validate=True)
    trimesh.repair.fix_winding(mesh)
    filled_vertices, filled_faces, n_holes = fill_boundary_loops(
            np.asarray(mesh.vertices), np.asarray(mesh.faces, dtype=np.int64))
    if n_holes:
        mesh = trimesh.Trimesh(vertices=filled_vertices, faces=filled_faces,
                               process=True, validate=True)
        trimesh.repair.fix_winding(mesh)
    trimesh.repair.fix_inversion(mesh, multibody=True)
    return mesh, n_holes


def inside_voxels(grid_vertices: np.ndarray, faces: np.ndarray, shape) -> np.ndarray:
    """Which voxels of a grid are inside a mesh. Vertices are in voxels, the
    center of voxel (i, j, k) is at (i + 0.5, j + 0.5, k + 0.5). The parity
    of crossings along X, Y and Z is used, a voxel is inside if at least two
    of them say so. This way, holes and other defects only change the result
    where rays of more than one direction cross them.
    """
    votes = np.zeros(shape, dtype=np.uint8)
    for axes in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
        # The rasterizer casts rays along its X axis and samples sections at
        # integer Z.
        points = grid_vertices[:, list(axes)].copy()
        points[:, 2] -= 0.5
        dims = np.array(shape)[list(axes)]
        raster = Raster(points, faces, dims)
        if raster.is_empty():
            continue
        mask = np.zeros(dims, dtype=bool)
        x_min, y_min = int(raster.min[0]), int(raster.min[1])
        x_max, y_max = int(raster.max[0]), int(raster.max[1])
        for z in range(int(raster.min[2]), int(raster.max[2])):
            rows, cols = raster.section(z)
            mask[x_min:x_max, y_min:y_max, z] = inside_region(rows, cols, x_min, x_max,
                                                              y_min, y_max)
        votes += np.transpose(mask, np.argsort(axes)).astype(np.uint8)
    return votes >= 2


def rebuild_from_voxels(vertices: np.ndarray, faces: np.ndarray,
                        voxel_size: Optional[float], smoothing: int,
                        simplify: bool) -> Tuple[trimesh.Trimesh, float]:
    """A closed surface around the voxels inside a mesh, with cubic voxels of
    this size (automatic if None). Returns the mesh and the voxel size.
    """
    lo, hi = vertices.min(axis=0), vertices.max(axis=0)
    extent = np.maximum(hi - lo, 1e-9)
    if voxel_size is None:
        voxel_size = float((np.prod(extent) / AUTO_REPAIR_VOXELS) ** (1 / 3))
        # Thin volumes need at least a few voxels across.
        voxel_size = min(voxel_size, float(extent.min()) / 4) if extent.min() > 0 else voxel_size
    if not voxel_size > 0:
        raise ValueError('The voxel size needs to be positive')
    # One voxel of padding on each side
    origin = lo - voxel_size
    shape = tuple(int(n) for n in np.ceil(extent / voxel_size).astype(np.int64) + 2)
    n_voxels = int(np.prod(shape))
    if n_voxels > MAX_REPAIR_VOXELS:
        raise ValueError(f'With a voxel size of {voxel_size:g} nm, the volume would '
                         f'have {n_voxels} voxels, more than {MAX_REPAIR_VOXELS}. '
                         'Please use a bigger voxel size.')
    mask = inside_voxels((vertices - origin) / voxel_size, faces, shape)
    if not np.any(mask):
        raise ValueError(f'No voxels of size {voxel_size:g} nm are inside the '
                         'volume, please use a smaller voxel size')
    mesh = create_mesh(mask, 'surface', smoothing, MAX_MESH_FACES, simplify)
    mesh = trimesh.Trimesh(vertices=origin + (np.asarray(mesh.vertices) + 0.5) * voxel_size,
                           faces=mesh.faces, process=False)
    return mesh, voxel_size


def repair_mesh(vertices, faces, voxel_size: Optional[float] = None, smoothing: int = 4,
                simplify: bool = True) -> Tuple[Optional[trimesh.Trimesh], Dict[str, Any]]:
    """Repair a mesh locally and, if it still isn't closed, rebuild it from
    voxels. Returns the repaired mesh (None if it was closed already) and
    information about the repair: the "method" ("none", "local" or "voxels"),
    the checks of the mesh "before" and "after" (see check_mesh()), the number
    of closed holes ("n_filled_holes") and the "voxel_size".
    """
    vertices = np.asarray(vertices, dtype=np.float64).reshape(-1, 3)
    faces = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    info: Dict[str, Any] = {'before': check_mesh(vertices, faces), 'method': 'none',
                            'n_filled_holes': 0, 'voxel_size': None}
    if info['before']['closed']:
        info['after'] = info['before']
        return None, info

    mesh, info['n_filled_holes'] = repair_locally(vertices, faces)
    info['method'] = 'local'
    check = check_mesh(mesh.vertices, mesh.faces)
    if not check['closed']:
        # Rebuild the cleaned up mesh, which has no duplicate triangles that
        # would confuse the inside test.
        mesh, info['voxel_size'] = rebuild_from_voxels(np.asarray(mesh.vertices),
                np.asarray(mesh.faces, dtype=np.int64), voxel_size, smoothing, simplify)
        info['method'] = 'voxels'
        check = check_mesh(mesh.vertices, mesh.faces)
    info['after'] = check
    return mesh, info


@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def fix_volumes(request:HttpRequest, project_id) -> JsonResponse:
    """Repair volumes that aren't closed (watertight), so that inside/outside
    tests work for them. Closed volumes don't change.

    A local repair keeps the mesh where it is fine: duplicate vertices are
    merged, degenerate and duplicate triangles removed, the orientation of
    triangles fixed and holes with a simple boundary closed. If the mesh still
    isn't closed, it is rebuilt from voxels: a closed surface (marching cubes)
    around the voxels inside the old mesh. With "replace", the volumes are
    updated (this needs permission to edit them), with "copy" repaired copies
    "<name> (fixed)" are created.

    Returns for each volume the "method" ("none", "local" or "voxels"), the
    "new_volume_id" (the same one with "replace", null without change), the
    checks "before" and "after" ("n_faces", "n_open_edges",
    "n_non_manifold_edges", "closed"), "n_filled_holes" and the "voxel_size"
    (nm) of a rebuild. Volumes that can't be repaired (e.g. too thin for the
    voxel size) have an "error" instead and don't change.
    ---
    parameters:
    - name: volume_ids
      description: The volumes to repair
      type: array
      items:
        type: integer
      paramType: form
      required: true
    - name: mode
      description: '"copy" (default) or "replace"'
      type: string
      paramType: form
      required: false
    - name: voxel_size
      description: |
        Edge length (nm) of the voxels if a volume is rebuilt. By default, its
        bounding box has about 2^22 voxels.
      type: number
      paramType: form
      required: false
    - name: smoothing
      description: Iterations of Taubin smoothing of rebuilt volumes (default 4)
      type: integer
      paramType: form
      required: false
    - name: simplify
      description: Merge triangles in flat regions of rebuilt volumes (default true)
      type: boolean
      paramType: form
      required: false
    """
    volume_ids = get_request_list(request.POST, 'volume_ids', map_fn=int)
    if not volume_ids:
        raise ValueError('Need at least one volume ID in "volume_ids"')
    mode = request.POST.get('mode') or 'copy'
    if mode not in REPAIR_MODES:
        raise ValueError(f'The mode needs to be one of: {", ".join(REPAIR_MODES)}')
    voxel_size_param = request.POST.get('voxel_size')
    voxel_size: Optional[float] = None
    if voxel_size_param not in (None, ''):
        try:
            voxel_size = float(voxel_size_param)  # type: ignore
        except ValueError:
            raise ValueError('The voxel size needs to be a number')
        if not math.isfinite(voxel_size) or voxel_size <= 0:
            raise ValueError('The voxel size needs to be positive')
    smoothing = get_int_param(request.POST, 'smoothing', 4, 0, 100)
    simplify = bool(get_request_bool(request.POST, 'simplify', True))

    volumes = {v.id: v for v in Volume.objects.filter(project_id=project_id, id__in=volume_ids)}
    missing = [v for v in volume_ids if v not in volumes]
    if missing:
        raise ValueError(f'Unknown volumes: {", ".join(map(str, missing))}')
    if mode == 'replace' and not request.user.is_superuser:
        cursor = connection.cursor()
        for volume in volumes.values():
            if not user_can_edit(cursor, request.user.id, volume.user_id):
                raise PermissionError(f'You don\'t have permission to change volume {volume.id}')
    meshes = get_volume_data(project_id, volume_ids)

    results: List[Dict[str, Any]] = []
    with transaction.atomic():
        record_action(request.user.id, 'volumes.fix', project_id)
        for volume_id in volume_ids:
            volume = volumes[volume_id]
            data = meshes.get(volume_id)
            if data is None:
                raise ValueError(f'Volume {volume_id} has no mesh')
            try:
                mesh, info = repair_mesh(data['vertices'], data['faces'], voxel_size,
                                         smoothing, simplify)
            except ValueError as e:
                results.append({'volume_id': volume_id, 'name': volume.name,
                                'new_volume_id': None, 'error': str(e)})
                continue
            new_volume_id = None
            if mesh is not None:
                options = {
                    'type': 'trimesh',
                    'title': volume.name if mode == 'replace' else f'{volume.name} (fixed)',
                    'comment': volume.comment,
                    'mesh': [np.asarray(mesh.vertices).tolist(),
                             np.asarray(mesh.faces).tolist()],
                }
                if mode == 'replace':
                    options['id'] = volume_id
                new_volume_id = TriangleMeshVolume(project_id, request.user.id, options).save()
            results.append(dict(info, volume_id=volume_id, name=volume.name,
                                new_volume_id=new_volume_id))

    return JsonResponse({'volumes': results})
