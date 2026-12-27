# -*- coding: utf-8 -*-
"""Writable stacks are user owned N5 datasets that are linked to a reference
stack. Users paint labels into them with the painting tool. Clients read
blocks through `serve_writable_stack_file()` and send changed blocks to
`write_blocks()`, which updates all scale levels. The N5 data itself is read and
written by catmaid.n5.

Each block has a state identifier: the ETag of its file, a hash of its
content. Writes have to provide the state identifiers of the blocks they are
based on and fail if a block changed in the meantime.
"""

import datetime
import json
import logging
import math
import os
import re
import secrets
import shutil
import time
from typing import Any, Dict, Iterator, List, Optional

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
from catmaid.control.common import get_request_list
from catmaid.models import (Project, Stack, StackMirror, UserRole,
        WritableStack, WritableStackShare)
from catmaid.n5 import (BACKGROUND_UPDATE_TIMEOUT, DEFAULT_COMPRESSION, BlockKey,
        LabelVolume, PendingUpdates, block_key, create_n5_container,
        decode_n5_block, make_etag, read_locked, stream_zip)
from catmaid.state import StateMatchingError


logger = logging.getLogger(__name__)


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
# Labels that new writable stacks start with, colors from Sasha Trubetskoy's
# list of distinct colors.
DEFAULT_LABEL_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
                        '#42d4f4', '#f032e6', '#bfef45']

# Namespace of the PostgreSQL advisory locks that serialize block writes of
# a writable stack: the first characters of "N5", 0x4e35.
ADVISORY_LOCK_NAMESPACE = 0x4e35

# The maximum number of blocks a single write request can contain
MAX_BLOCKS_PER_WRITE = 64

# Writable stacks that are created from volumes in the background (see
# catmaid.control.painting_volumes) have this "status" in their metadata until
# they are complete. Their data can't be changed until then.
STATUS_RASTERIZING = 'rasterizing'

# Coarser scale levels are updated by a Celery task after a save, if this isn't
# disabled with the setting WRITABLE_STACK_BACKGROUND_SCALE_LEVELS. The task
# starts after a delay (in seconds), so that it can combine multiple saves.
BACKGROUND_UPDATE_DELAY = 1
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


def normalize_etag(etag: Optional[str]) -> Optional[str]:
    """Compare ETags independent of weak markers, which e.g. compressing
    middleware adds. An empty state identifier means the block doesn't exist.
    """
    if not etag:
        return None
    if etag.startswith('W/'):
        etag = etag[2:]
    return etag


def get_downsample_factors(stack: Stack) -> List[List[int]]:
    """The downsampling factors of all scale levels of a stack. Like the
    front-end, assume factor two downsampling in X and Y if a stack doesn't
    define its scale levels.
    """
    if stack.downsample_factors:
        return [[int(f.x), int(f.y), int(f.z)] for f in stack.downsample_factors]
    mirrors = StackMirror.objects.filter(stack=stack)
    min_size = min([min(m.tile_width, m.tile_height) for m in mirrors] or [0])
    max_dim = max(stack.dimension.x - 1, stack.dimension.y - 1)
    max_s = max(0, math.ceil(math.log2(max_dim / min_size))) \
            if min_size > 0 and max_dim > 0 else 0
    return [[2**s, 2**s, 1] for s in range(max_s + 1)]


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

        create_n5_container(get_writable_stack_path(writable_stack.path),
                metadata['dataset'], metadata['dataset_size'],
                get_downsample_factors(stack), dtype, block_size, resolution,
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

        yield from stream_zip(root, folder, exclude=[pending.path])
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
