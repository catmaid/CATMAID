# -*- coding: utf-8 -*-

import gzip
import io
import json
import os
import struct
import tempfile
import zipfile
import zlib
from pathlib import Path
from unittest import mock

import numpy as np
import psycopg

try:
    import pyn5
except ImportError:
    # Optional dependency, not available for PyPy
    pyn5 = None

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import override_settings
from guardian.shortcuts import assign_perm

from catmaid.control.writable_stack import (ADVISORY_LOCK_NAMESPACE,
        get_writable_stack_path, stream_n5_zip, update_scale_levels_task)
from catmaid.fields import Double3D, Integer3D
from catmaid.models import (Project, ProjectStack, Stack, User,
        WritableStack, WritableStackShare)
from catmaid.n5 import (BACKGROUND_UPDATE_TIMEOUT, LabelVolume, PendingUpdates,
        block_checksum, decode_n5_block, label_mode)
from catmaid.n5 import encode_n5_block as encode_dataset_block

from .common import CatmaidApiTestCase


def encode_n5_block(data, dtype):
    """Encode a block (axes x, y, z) like n5-wasm does it for gzip datasets."""
    header = struct.pack('>HH', 0, data.ndim) + \
            struct.pack(f'>{data.ndim}I', *data.shape)
    payload = np.asarray(data, dtype=np.dtype(dtype).newbyteorder('>')) \
            .transpose().tobytes()
    return header + gzip.compress(payload)


@override_settings(MEDIA_ROOT=Path(tempfile.TemporaryDirectory().name), CELERY_BROKER_URL=None)
class WritableStacksApiTests(CatmaidApiTestCase):

    def setUp(self):
        super().setUp()
        # Cached read access of earlier tests
        cache.clear()
        # A small stack with three scale levels
        self.stack = Stack.objects.create(title='Painting test stack',
                dimension=Integer3D(20, 12, 3), resolution=Double3D(4, 4, 40),
                downsample_factors=[Integer3D(1, 1, 1), Integer3D(2, 2, 1),
                                    Integer3D(4, 4, 1)])
        ProjectStack.objects.create(project_id=self.test_project_id,
                                    stack=self.stack)

    def create_writable_stack(self, dtype=None, block_size=(4, 4, 1),
                              volume_type=None):
        metadata = {'block_size': list(block_size)}
        if dtype:
            metadata['dtype'] = dtype
        if volume_type:
            metadata['type'] = volume_type
        elif dtype in ('uint8', 'uint16', 'float32'):
            metadata['type'] = 'raw'
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/', {
            'stack_id': self.stack.id,
            'name': 'Test painting',
            'metadata': json.dumps(metadata),
        })
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))

    def write(self, ws_id, scale_level, blocks, dtype='uint32', location=None):
        """Blocks are tuples of grid position, etag, data, mask and optionally
        the offset of the data and mask in the block.
        """
        data = {
            'scale_level': scale_level,
            'blocks': json.dumps([{'grid_position': list(b[0]), 'etag': b[1],
                                   **({'offset': b[4]} if len(b) > 4 else {})}
                                  for b in blocks]),
        }
        if location is not None:
            data['location'] = location if isinstance(location, str) else json.dumps(location)
        for i, (_, _, block, mask, *_) in enumerate(blocks):
            data[f'block{i}'] = SimpleUploadedFile(f'block{i}', encode_n5_block(block, dtype))
            data[f'mask{i}'] = SimpleUploadedFile(f'mask{i}', encode_n5_block(mask, 'uint8'))
        return self.client.post(f'/{self.test_project_id}/writable-stacks/{ws_id}/blocks', data)

    def read_level(self, ws, level):
        if pyn5 is None:
            self.skipTest('pyn5 is not installed')
        root = get_writable_stack_path(ws['path'])
        dataset = pyn5.open(root, f'volumes/main/s{level}', ws['metadata']['dtype'].upper(), True)
        attrs = json.load(open(os.path.join(root, f'volumes/main/s{level}', 'attributes.json')))
        return dataset.read_ndarray([0, 0, 0], attrs['dimensions'])

    def test_label_mode(self):
        values = np.array([
            [1, 1, 2, 3],  # Most frequent wins
            [0, 0, 5, 5],  # Ties prefer non-zero labels
            [7, 0, 3, 0],  # ... and then the smaller label
            [0, 9, 9, 4],  # Invalid values don't count
        ], dtype=np.uint32)
        valid = np.array([
            [True, True, True, True],
            [True, True, True, True],
            [True, True, True, True],
            [True, False, False, True],
        ])
        self.assertEqual([1, 5, 0, 4], label_mode(values, valid).tolist())

    def test_decode_n5_block(self):
        data = np.arange(24, dtype=np.uint64).reshape((4, 3, 2)) * 2**40
        decoded = decode_n5_block(encode_n5_block(data, 'uint64'), 'uint64',
                                  {'type': 'gzip'}, 24)
        self.assertTrue(np.array_equal(data, decoded))
        with self.assertRaises(ValueError):
            decode_n5_block(encode_n5_block(data, 'uint64'), 'uint64',
                            {'type': 'gzip'}, 12)

    def test_encode_n5_block(self):
        # A block at the edge of the dataset, i.e. smaller than the block size
        data = np.arange(24).reshape((4, 3, 2))
        for dtype in ('uint8', 'uint16', 'uint32', 'uint64', 'float32'):
            block = data.astype(dtype) * (2**40 if dtype == 'uint64' else 1)
            for compression in ({'type': 'gzip', 'level': -1}, {'type': 'raw'},
                                {'type': 'gzip', 'useZlib': True}):
                # The memory layout must not matter.
                for order in ('C', 'F'):
                    encoded = encode_dataset_block(np.array(block, order=order),
                                                   dtype, compression)
                    decoded = decode_n5_block(encoded, dtype, compression, 24)
                    self.assertEqual(np.dtype(dtype), decoded.dtype)
                    self.assertTrue(np.array_equal(block, decoded))
        with self.assertRaises(ValueError):
            encode_dataset_block(data, 'uint32', {'type': 'lz4'})

    def test_write_block_regions(self):
        """Regions of blocks give the same result as full blocks on all scale
        levels, for all data types and with and without threads. Blocks are
        compatible with pyn5 in both directions.
        """
        if pyn5 is None:
            self.skipTest('pyn5 is not installed')
        self.fake_authentication()
        rng = np.random.RandomState(0)
        for dtype, n_threads in (('uint8', 1), ('uint16', 4), ('uint32', 4),
                                 ('uint32', 1), ('uint64', 4), ('float32', 4)):
            with override_settings(WRITABLE_STACK_BLOCK_THREADS=n_threads):
                # The stack has 20x12x3 voxels, blocks at the end are cut off.
                full = self.create_writable_stack(dtype, block_size=(8, 8, 2))
                cropped = self.create_writable_stack(dtype, block_size=(8, 8, 2))
                # Existing data, written by pyn5
                existing = np.asfortranarray(rng.randint(0, 3, (20, 12, 3)).astype(dtype))
                for ws in (full, cropped):
                    pyn5.open(get_writable_stack_path(ws['path']), 'volumes/main/s0',
                              dtype.upper(), False).write_ndarray([0, 0, 0], existing, 0)

                expected = existing.copy()
                full_blocks, cropped_blocks = [], []
                volume = LabelVolume(get_writable_stack_path(full['path']), 'volumes/main')
                for position, offset, size in (((0, 0, 0), [1, 2, 0], (5, 3, 2)),
                                               ((1, 0, 0), [0, 7, 1], (8, 1, 1)),
                                               # Partly outside of the stack
                                               ((2, 1, 1), [2, 1, 0], (6, 7, 2))):
                    block = np.zeros((8, 8, 2), dtype=dtype)
                    mask = np.zeros((8, 8, 2), dtype=np.uint8)
                    region = tuple(slice(o, o + n) for o, n in zip(offset, size))
                    block[region] = rng.randint(0, 5, size)
                    mask[region] = rng.randint(0, 2, size)
                    etag = volume.block_etag(0, position)
                    full_blocks.append((position, etag, block, mask))
                    cropped_blocks.append((position, etag, block[region], mask[region], offset))
                    for x, y, z in np.argwhere(mask):
                        voxel = (position[0] * 8 + x, position[1] * 8 + y, position[2] * 2 + z)
                        if voxel[0] < 20 and voxel[1] < 12 and voxel[2] < 3:
                            expected[voxel] = block[x, y, z]

                results = []
                for ws, blocks in ((full, full_blocks), (cropped, cropped_blocks)):
                    response = self.write(ws['id'], 0, blocks, dtype)
                    self.assertStatus(response)
                    results.append(json.loads(response.content.decode('utf-8')))
                self.assertEqual(results[0], results[1])
                self.assertEqual(int((expected != existing).sum()), results[1]['n_changed_voxels'])
                self.assertTrue(np.array_equal(expected, self.read_level(cropped, 0)))
                for level in (1, 2):
                    self.assertTrue(np.array_equal(self.read_level(full, level),
                                                   self.read_level(cropped, level)))
                # The returned states are the ones of the written files.
                volume = LabelVolume(get_writable_stack_path(cropped['path']), 'volumes/main')
                for b in results[1]['blocks']:
                    self.assertEqual(volume.block_etag(b['scale_level'], b['grid_position']),
                                     b['etag'])

    def assert_same_levels(self, a, b):
        for level in range(3):
            np.testing.assert_array_equal(self.read_level(a, level), self.read_level(b, level))

    def random_write(self, rng, ws, level, etags=None):
        """Paint random voxels into a random block with its current state."""
        volume = LabelVolume(get_writable_stack_path(ws['path']), 'volumes/main')
        position = [int(rng.randint(n)) for n in volume.levels[level].num_blocks()]
        block = rng.randint(0, 4, (4, 4, 2)).astype(np.uint32)
        mask = (rng.rand(4, 4, 2) < 0.5).astype(np.uint8)
        return position, volume.block_etag(level, position), block, mask

    @override_settings(CELERY_BROKER_URL='memory://')
    def test_background_scale_levels(self):
        """Background updates have the same result as updates in the request, no
        matter how many saves on which scale levels they combine.
        """
        self.fake_authentication()
        rng = np.random.RandomState(1)
        direct = self.create_writable_stack(block_size=(4, 4, 2))
        background = self.create_writable_stack(block_size=(4, 4, 2))
        root = get_writable_stack_path(background['path'])
        n_tasks = 0
        for n in range(30):
            level = int(rng.choice([0, 0, 0, 1, 2]))
            position, etag, block, mask = self.random_write(rng, direct, level)
            with override_settings(WRITABLE_STACK_BACKGROUND_SCALE_LEVELS=False):
                response = self.write(direct['id'], level, [(position, etag, block, mask)])
            self.assertStatus(response)
            self.assertFalse(json.loads(response.content.decode('utf-8'))['background'])

            was_pending = bool(PendingUpdates(root).regions)
            etag = LabelVolume(root, 'volumes/main').block_etag(level, position)
            with mock.patch.object(update_scale_levels_task, 'apply_async') as apply_async:
                response = self.write(background['id'], level, [(position, etag, block, mask)])
            self.assertStatus(response)
            result = json.loads(response.content.decode('utf-8'))
            volume = LabelVolume(root, 'volumes/main')
            for block_info in result['blocks']:
                self.assert_block_info(volume, block_info)
            if result['background']:
                self.assertTrue(all(b['scale_level'] <= level for b in result['blocks']))
                # Only one task is scheduled for multiple saves.
                self.assertEqual(0 if was_pending else 1, apply_async.call_count)
                n_tasks += apply_async.call_count
            for finer in range(level + 1):
                if not was_pending:
                    np.testing.assert_array_equal(self.read_level(direct, finer),
                                                  self.read_level(background, finer))
            if n % 4 == 3:
                with mock.patch('catmaid.control.writable_stack.msg_user') as msg_user:
                    update_scale_levels_task(background['id'])
                self.assertFalse(PendingUpdates(root).regions)
                self.assert_same_levels(direct, background)
                if msg_user.called:
                    messages = [c[0] for c in msg_user.call_args_list]
                    self.assertEqual({(self.test_user_id, 'writable-stack-blocks-changed')},
                                     {m[:2] for m in messages})
                    self.assertEqual([False] * (len(messages) - 1) + [True],
                                     [m[2]['done'] for m in messages])
                    volume = LabelVolume(root, 'volumes/main')
                    final = {(b['scale_level'], *b['grid_position']): b
                             for m in messages for b in m[2]['blocks']}
                    for block_info in final.values():
                        self.assert_block_info(volume, block_info)
        self.assertGreater(n_tasks, 3)

    def assert_block_info(self, volume, block_info):
        """Clients get the state and the checksum of written blocks."""
        level, position = block_info['scale_level'], block_info['grid_position']
        self.assertEqual(volume.block_etag(level, position), block_info['etag'])
        # Sent blocks without changes aren't written and have no checksum.
        if 'checksum' in block_info:
            data = volume.stored_block(level, position)
            self.assertEqual(zlib.crc32(data.astype('>u4').tobytes(order='F')),
                             block_info['checksum'])

    def test_block_checksum(self):
        data = np.arange(24).reshape(2, 3, 4)
        for dtype in ('uint8', 'uint16', 'uint32', 'uint64', 'float32'):
            expected = zlib.crc32(data.astype(np.dtype(dtype).newbyteorder('>')).tobytes(order='F'))
            for compression in ({'type': 'gzip', 'level': -1}, {'type': 'raw'}):
                encoded = encode_dataset_block(data, dtype, compression)
                self.assertEqual(expected, block_checksum(encoded, compression))
        compression = {'type': 'gzip', 'level': -1, 'useZlib': True}
        self.assertIsNone(block_checksum(encode_dataset_block(data, 'uint8', compression),
                                         compression))

    def paint_square(self, ws, value, size=4, **kwargs):
        block = np.full((size, size, 1), value, dtype=np.uint32)
        volume = LabelVolume(get_writable_stack_path(ws['path']), 'volumes/main')
        return self.write(ws['id'], 0, [((0, 0, 0), volume.block_etag(0, (0, 0, 0)), block,
                                         np.ones(block.shape, dtype=np.uint8), [0, 0, 0])], **kwargs)

    @override_settings(CELERY_BROKER_URL='memory://')
    def test_background_scale_levels_fallback(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        root = get_writable_stack_path(ws['path'])

        # Without broker, all scale levels are updated right away and the next
        # saves don't try it again for a while.
        with mock.patch.object(update_scale_levels_task, 'apply_async',
                               side_effect=OSError('No broker')) as apply_async:
            for value in (1, 2):
                response = self.paint_square(ws, value)
                self.assertStatus(response)
                self.assertFalse(json.loads(response.content.decode('utf-8'))['background'])
                self.assertEqual(value, self.read_level(ws, 2)[0, 0, 0])
        self.assertEqual(1, apply_async.call_count)
        self.assertFalse(PendingUpdates(root).regions)
        cache.clear()

        with mock.patch.object(update_scale_levels_task, 'apply_async') as apply_async:
            self.assertTrue(json.loads(self.paint_square(ws, 3).content.decode('utf-8'))['background'])
            self.assertTrue(json.loads(self.paint_square(ws, 4).content.decode('utf-8'))['background'])
            self.assertEqual(1, apply_async.call_count)
            self.assertEqual(4, self.read_level(ws, 0)[0, 0, 0])
            self.assertEqual(2, self.read_level(ws, 2)[0, 0, 0])
            # If no worker runs the task, a later save updates everything.
            pending = PendingUpdates(root)
            pending.task_time -= BACKGROUND_UPDATE_TIMEOUT + 1
            pending.save()
            response = self.paint_square(ws, 5)
            self.assertStatus(response)
            result = json.loads(response.content.decode('utf-8'))
            self.assertFalse(result['background'])
            self.assertEqual({0, 1, 2}, {b['scale_level'] for b in result['blocks']})
            self.assertEqual(5, self.read_level(ws, 2)[0, 0, 0])

            # Exports and merges need matching scale levels.
            self.paint_square(ws, 6)
            data = b''.join(stream_n5_zip(root, 'a.n5', ws['id']))
            self.assertEqual(6, self.read_level(ws, 2)[0, 0, 0])
            names = zipfile.ZipFile(io.BytesIO(data)).namelist()
            self.assertFalse([n for n in names if 'pending' in n])
            self.assertIn('a.n5/volumes/main/s2/0/0/0', names)
            self.paint_square(ws, 7)
            response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/merge-labels',
                                        {'source': '7', 'target': '8'})
            self.assertStatus(response)
            for level in range(3):
                self.assertEqual(8, self.read_level(ws, level)[0, 0, 0])

            # The task does nothing for deleted painting layers.
            self.paint_square(ws, 9)
            response = self.client.delete(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/')
            self.assertStatus(response)
            update_scale_levels_task(ws['id'])
            self.assertFalse(os.path.exists(root))

    @override_settings(CELERY_BROKER_URL='memory://')
    def test_painting_on_background_updated_blocks(self):
        """Changes that are based on a block from before a background update
        are saved, but not if somebody changed the block itself.
        """
        self.fake_authentication()
        ws = self.create_writable_stack()
        root = get_writable_stack_path(ws['path'])

        def etag(level):
            return LabelVolume(root, 'volumes/main').block_etag(level, (0, 0, 0))

        block = np.full((1, 1, 1), 9, dtype=np.uint32)
        mask = np.ones((1, 1, 1), dtype=np.uint8)
        with mock.patch.object(update_scale_levels_task, 'apply_async'):
            self.assertStatus(self.paint_square(ws, 5))
            self.assertIsNone(etag(1))
            update_scale_levels_task(ws['id'])
            first = etag(1)
            self.assertIsNotNone(first)
            # The client read the block when it didn't exist yet.
            response = self.write(ws['id'], 1, [((0, 0, 0), None, block, mask, [3, 3, 0])])
            self.assertStatus(response)
            result = [b for b in json.loads(response.content.decode('utf-8'))['blocks']
                      if b['scale_level'] == 1]
            self.assertEqual(1, len(result))
            self.assertTrue(result[0]['rebased'])
            self.assert_block_info(LabelVolume(root, 'volumes/main'), result[0])
            s1 = self.read_level(ws, 1)
            self.assertEqual(9, s1[3, 3, 0])
            self.assertTrue(np.all(s1[:2, :2, 0] == 5))

            # This was a change of the block itself, older states are stale.
            for old in (None, first):
                response = self.write(ws['id'], 1, [((0, 0, 0), old, block, mask, [2, 3, 0])])
                self.assertEqual(409, response.status_code)

    def test_invalid_block_regions(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        data = np.ones((2, 2, 1), dtype=np.uint32)
        mask = np.ones((2, 2, 1), dtype=np.uint8)
        for offset in ([-1, 0, 0], [3, 0, 0], [0, 3, 0], [0, 0, 1], [0, 0], 0, ['a', 0, 0]):
            response = self.write(ws['id'], 0, [((0, 0, 0), None, data, mask, offset)])
            self.assertEqual(400, response.status_code, offset)
        # Without offset, only full blocks are allowed.
        response = self.write(ws['id'], 0, [((0, 0, 0), None, data, mask)])
        self.assertEqual(400, response.status_code)
        # The mask needs to have the size of the data.
        response = self.write(ws['id'], 0, [((0, 0, 0), None, data, mask[:1], [0, 0, 0])])
        self.assertEqual(400, response.status_code)
        self.assertEqual(0, self.read_level(ws, 0).sum())

        response = self.write(ws['id'], 0, [((0, 0, 0), None, data, mask, [2, 2, 0])])
        self.assertStatus(response)
        self.assertEqual(4, self.read_level(ws, 0)[2:4, 2:4, 0].sum())
        # A stale state is also found for regions.
        response = self.write(ws['id'], 0, [((0, 0, 0), None, data, mask, [0, 0, 0])])
        self.assertEqual(409, response.status_code)
        self.assertEqual(4, self.read_level(ws, 0).sum())

    def test_create_writable_stack(self):
        self.fake_authentication()
        ws = self.create_writable_stack()

        # Label volumes by default, their labels come from the label space.
        self.assertEqual('label', ws['metadata']['type'])
        self.assertEqual('uint32', ws['metadata']['dtype'])
        self.assertEqual([], ws['metadata']['labels'])
        self.assertTrue(ws['is_owner'])
        self.assertEqual([], ws['shared_with'])

        root = get_writable_stack_path(ws['path'])
        root_attrs = json.load(open(os.path.join(root, 'attributes.json')))
        self.assertEqual('label', root_attrs['type'])
        self.assertEqual([[1, 1, 1], [2, 2, 1], [4, 4, 1]], root_attrs['downsamplingFactors'])
        for level, dims in enumerate([[20, 12, 3], [10, 6, 3], [5, 3, 3]]):
            attrs = json.load(open(os.path.join(root, f'volumes/main/s{level}', 'attributes.json')))
            self.assertEqual(dims, attrs['dimensions'])
            self.assertEqual([4, 4, 1], attrs['blockSize'])
            self.assertEqual('uint32', attrs['dataType'])
            self.assertEqual('gzip', attrs['compression']['type'])

        response = self.client.get(f'/{self.test_project_id}/writable-stacks/',
                                   {'stack_id': self.stack.id})
        self.assertStatus(response)
        listed = json.loads(response.content.decode('utf-8'))
        self.assertEqual([ws['id']], [w['id'] for w in listed])

        # Raw volumes are uint8 by default and have predefined labels.
        raw = self.create_writable_stack(volume_type='raw')
        self.assertEqual('raw', raw['metadata']['type'])
        raw_attrs = json.load(open(os.path.join(get_writable_stack_path(raw['path']),
                                                'attributes.json')))
        self.assertEqual('raw', raw_attrs['type'])
        self.assertEqual('uint8', raw['metadata']['dtype'])
        self.assertEqual(8, len(raw['metadata']['labels']))
        self.assertEqual({'value': '1', 'name': 'Label 1', 'color': '#e6194b'},
                         raw['metadata']['labels'][0])

        # Each volume type allows only its data types.
        for volume_type, dtype in (('label', 'float32'), ('label', 'uint8'),
                                   ('raw', 'uint32'), ('raw', 'uint64'),
                                   ('other', 'uint32'), ('raw', 'float64')):
            response = self.client.post(f'/{self.test_project_id}/writable-stacks/', {
                'stack_id': self.stack.id,
                'name': 'Invalid painting',
                'metadata': json.dumps({'type': volume_type, 'dtype': dtype}),
            })
            self.assertEqual(400, response.status_code, (volume_type, dtype))

        # Writable stacks without volume type get one from their data type.
        WritableStack.objects.filter(pk=raw['id']).update(metadata={'dtype': 'uint16'})
        WritableStack.objects.filter(pk=ws['id']).update(metadata={'dtype': 'uint64'})
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/')
        types = {w['id']: w['metadata']['type'] for w in
                 json.loads(response.content.decode('utf-8'))}
        self.assertEqual({ws['id']: 'label', raw['id']: 'raw'}, types)

    def test_write_blocks_and_scale_levels(self):
        self.fake_authentication()
        ws = self.create_writable_stack()

        # Paint label 7 into a 2x2 square at x 2-3 and y 2-3 of block (0, 0, 1)
        # on scale level zero.
        block = np.zeros((4, 4, 1), dtype=np.uint32)
        block[2:4, 2:4, 0] = 7
        mask = (block != 0).astype(np.uint8)
        response = self.write(ws['id'], 0, [((0, 0, 1), None, block, mask)])
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertEqual(4, result['n_changed_voxels'])
        written = {(b['scale_level'], *b['grid_position']): b['etag'] for b in result['blocks']}
        # The block itself and the changed block of scale level one. Scale
        # level two doesn't change (see below).
        self.assertEqual({(0, 0, 0, 1), (1, 0, 0, 1)}, set(written.keys()))

        s0 = self.read_level(ws, 0)
        self.assertEqual(4, (s0 == 7).sum())
        self.assertTrue(np.all(s0[2:4, 2:4, 1] == 7))
        s1 = self.read_level(ws, 1)
        self.assertEqual([[7]], s1[1:2, 1:2, 1].reshape(1, 1).tolist())
        self.assertEqual(1, (s1 == 7).sum())
        s2 = self.read_level(ws, 2)
        # The 2x2 group of s1 voxels has one 7 and three zeros: the most
        # frequent value wins.
        self.assertEqual(0, s2.sum())

        # Served blocks have the returned state as ETag
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/volumes/main/s0/0/0/1'
        response = self.client.get(url)
        self.assertStatus(response, code=200)
        self.assertEqual(written[(0, 0, 0, 1)], response['ETag'])
        self.assertEqual('private, no-cache', response['Cache-Control'])
        response = self.client.get(url, HTTP_IF_NONE_MATCH=written[(0, 0, 0, 1)])
        self.assertEqual(304, response.status_code)
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/volumes/main/s0/1/1/1')
        self.assertEqual(404, response.status_code)
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/../../secret')
        self.assertEqual(404, response.status_code)

        # Writing with a stale state fails and writes nothing
        block[0, 0, 0] = 3
        mask[0, 0, 0] = 1
        response = self.write(ws['id'], 0, [((0, 0, 1), None, block, mask)])
        self.assertEqual(409, response.status_code)
        error = json.loads(response.content.decode('utf-8'))
        self.assertEqual('BlockStateMatchingError', error['type'])
        self.assertEqual([{'scale_level': 0, 'grid_position': [0, 0, 1],
                           'etag': written[(0, 0, 0, 1)]}], error['meta']['stale_blocks'])
        self.assertEqual(0, (self.read_level(ws, 0) == 3).sum())

        # Only masked voxels are written: the zeros outside the mask don't
        # overwrite the existing label.
        block = np.zeros((4, 4, 1), dtype=np.uint32)
        block[0, 0, 0] = 3
        mask = np.zeros((4, 4, 1), dtype=np.uint8)
        mask[0, 0, 0] = 1
        response = self.write(ws['id'], 0, [((0, 0, 1), written[(0, 0, 0, 1)], block, mask)])
        self.assertStatus(response)
        s0 = self.read_level(ws, 0)
        self.assertEqual(4, (s0 == 7).sum())
        self.assertEqual(3, s0[0, 0, 1])

        # Painting on scale level one also updates the finer level zero and the
        # coarser level two.
        etag_s1 = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/volumes/main/s1/0/0/1')['ETag']
        block = np.zeros((4, 4, 1), dtype=np.uint32)
        block[2:4, 2:4, 0] = 9
        mask = (block != 0).astype(np.uint8)
        response = self.write(ws['id'], 1, [((0, 0, 1), etag_s1, block, mask)])
        self.assertStatus(response)
        s0 = self.read_level(ws, 0)
        self.assertTrue(np.all(s0[4:8, 4:8, 1] == 9))
        self.assertEqual(16, (s0 == 9).sum())
        s2 = self.read_level(ws, 2)
        self.assertEqual(9, s2[1, 1, 1])

    def test_uint64_labels(self):
        self.fake_authentication()
        ws = self.create_writable_stack(dtype='uint64')
        label = 2**63 + 5
        block = np.zeros((4, 4, 1), dtype=np.uint64)
        block[1, 2, 0] = label
        mask = (block != 0).astype(np.uint8)
        response = self.write(ws['id'], 0, [((1, 1, 0), None, block, mask)], 'uint64')
        self.assertStatus(response)
        self.assertEqual(label, int(self.read_level(ws, 0)[5, 6, 0]))

        # Label values are stored as strings
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/', {
            'labels': json.dumps([{'value': str(label), 'name': 'Big', 'color': '#ff0000'}]),
        })
        self.assertStatus(response)
        updated = json.loads(response.content.decode('utf-8'))
        self.assertEqual([{'value': str(label), 'name': 'Big', 'color': '#ff0000'}],
                         updated['metadata']['labels'])

    def test_float32_raw_values(self):
        self.fake_authentication()
        ws = self.create_writable_stack(dtype='float32')
        self.assertEqual('raw', ws['metadata']['type'])
        block = np.zeros((4, 4, 1), dtype=np.float32)
        block[0:2, 0:2, 0] = 0.25
        block[2, 2, 0] = -1.5
        mask = (block != 0).astype(np.uint8)
        response = self.write(ws['id'], 0, [((0, 0, 1), None, block, mask)], 'float32')
        self.assertStatus(response)
        s0 = self.read_level(ws, 0)
        self.assertEqual(np.float32, s0.dtype)
        self.assertEqual(4, (s0 == 0.25).sum())
        self.assertEqual(-1.5, s0[2, 2, 1])
        # The 2x2 group of 0.25 is the most frequent value
        self.assertEqual(0.25, self.read_level(ws, 1)[0, 0, 1])

        # Labels are floats, stored as strings
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/', {
            'labels': json.dumps([{'value': '0.1', 'name': 'Tenth', 'color': '#ff0000'}]),
        })
        self.assertStatus(response)
        self.assertEqual('0.1', json.loads(response.content.decode('utf-8'))
                         ['metadata']['labels'][0]['value'])
        for value in ('0', 'nan', 'inf', 'a'):
            response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/', {
                'labels': json.dumps([{'value': value}]),
            })
            self.assertEqual(400, response.status_code, value)

        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/nearest-label',
                                   {'x': 0, 'y': 0, 'z': 1})
        self.assertEqual({'found': True, 'x': 0, 'y': 0, 'z': 1, 'label': '0.25'},
                         json.loads(response.content.decode('utf-8')))

        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/merge-labels',
                                    {'source': '0.25', 'target': '-1.5'})
        self.assertStatus(response)
        self.assertEqual(4, json.loads(response.content.decode('utf-8'))['n_changed_voxels'])
        self.assertEqual(5, (self.read_level(ws, 0) == -1.5).sum())

    def test_sharing(self):
        owner = User.objects.get(username='test2')
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        assign_perm('can_annotate', other, project)

        self.fake_authentication()
        ws = self.create_writable_stack()
        file_url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/attributes.json'

        self.fake_authentication(username='test1')
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/')
        self.assertEqual([], json.loads(response.content.decode('utf-8')))
        self.assertEqual(403, self.client.get(file_url).status_code)

        self.fake_authentication()
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/shares',
                                    {'user_ids': [other.id, owner.id]})
        self.assertStatus(response)
        self.assertEqual([other.id], json.loads(response.content.decode('utf-8'))['shared_with'])
        self.assertTrue(WritableStackShare.objects.filter(writable_stack_id=ws['id'],
                                                          user=other).exists())

        self.fake_authentication(username='test1')
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/')
        listed = json.loads(response.content.decode('utf-8'))
        self.assertEqual([ws['id']], [w['id'] for w in listed])
        self.assertFalse(listed[0]['is_owner'])
        self.assertEqual('test2', listed[0]['owner'])
        self.assertNotIn('shared_with', listed[0])
        self.assertStatus(self.client.get(file_url))

        # Shared writable stacks can't be changed by others
        block = np.ones((4, 4, 1), dtype=np.uint32)
        response = self.write(ws['id'], 0, [((0, 0, 0), None, block, block.astype(np.uint8))])
        self.assertEqual(403, response.status_code)
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/',
                                    {'name': 'Taken'})
        self.assertEqual(403, response.status_code)
        response = self.client.delete(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/')
        self.assertEqual(403, response.status_code)

        # Unsharing removes access again
        self.fake_authentication()
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/shares',
                                    {'user_ids': []})
        self.assertStatus(response)
        self.fake_authentication(username='test1')
        self.assertEqual(403, self.client.get(file_url).status_code)

        # Deleting removes the N5 data
        self.fake_authentication()
        root = get_writable_stack_path(ws['path'])
        self.assertTrue(os.path.isdir(root))
        response = self.client.delete(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/')
        self.assertStatus(response)
        self.assertFalse(os.path.exists(root))
        self.assertFalse(WritableStack.objects.filter(id=ws['id']).exists())

    def test_read_access_cache(self):
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        self.fake_authentication()
        ws = self.create_writable_stack()
        file_url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/n5/attributes.json'
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/shares',
                                    {'user_ids': [other.id]})
        self.assertStatus(response)

        self.fake_authentication(username='test1')
        self.assertStatus(self.client.get(file_url))
        # Read access is cached: a share removed without the API still works
        # until the cache entry expires.
        WritableStackShare.objects.filter(writable_stack_id=ws['id']).delete()
        self.assertStatus(self.client.get(file_url))
        # The cache is only used with a timeout
        with override_settings(WRITABLE_STACK_READ_ACCESS_CACHE_TIMEOUT=0):
            self.assertEqual(403, self.client.get(file_url).status_code)
        cache.clear()
        self.assertEqual(403, self.client.get(file_url).status_code)
        # Denied access isn't cached
        WritableStackShare.objects.create(writable_stack_id=ws['id'], user=other)
        self.assertStatus(self.client.get(file_url))
        # Cached access is only valid for the same project
        response = self.client.get(f'/{self.test_project_id + 1000}/writable-stacks/{ws["id"]}/n5/attributes.json')
        self.assertEqual(404, response.status_code)

    def test_last_location(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/'
        block = np.zeros((4, 4, 1), dtype=np.uint32)
        block[1, 1, 0] = 3
        mask = (block != 0).astype(np.uint8)

        def last_location():
            response = self.client.get(url)
            self.assertStatus(response)
            return json.loads(response.content.decode('utf-8'))['metadata'].get('last_location')

        self.assertIsNone(last_location())

        # The location is stored with the write
        response = self.write(ws['id'], 0, [((0, 0, 0), None, block, mask)],
                               location={'x': 1, 'y': 1, 'z': 0, 's': 0.5})
        self.assertStatus(response)
        etag = json.loads(response.content.decode('utf-8'))['blocks'][0]['etag']
        self.assertEqual({'x': 1, 'y': 1, 'z': 0, 's': 0.5}, last_location())

        # Writes without location keep it
        block[2, 2, 0] = 3
        mask = (block != 0).astype(np.uint8)
        response = self.write(ws['id'], 0, [((0, 0, 0), etag, block, mask)])
        self.assertStatus(response)
        etag = json.loads(response.content.decode('utf-8'))['blocks'][0]['etag']
        self.assertEqual({'x': 1, 'y': 1, 'z': 0, 's': 0.5}, last_location())

        # Invalid locations, nothing is written
        for location in ['[1, 2, 3]', '{"x": 1.5, "y": 1, "z": 0, "s": 0}',
                         '{"x": 1, "y": 1, "z": true, "s": 0}',
                         '{"x": 1, "y": 1, "z": 0}',
                         '{"x": 1, "y": 1, "z": 0, "s": NaN}']:
            response = self.write(ws['id'], 0, [((0, 0, 0), etag, block, mask)],
                                  location=location)
            self.assertEqual(400, response.status_code, location)
        self.assertEqual({'x': 1, 'y': 1, 'z': 0, 's': 0.5}, last_location())

        # Stale writes don't store the location
        response = self.write(ws['id'], 0, [((0, 0, 0), None, block, mask)],
                              location={'x': 3, 'y': 3, 'z': 2, 's': 1})
        self.assertEqual(409, response.status_code)
        self.assertEqual({'x': 1, 'y': 1, 'z': 0, 's': 0.5}, last_location())

        # A later write replaces it
        response = self.write(ws['id'], 0, [((0, 0, 2), None, block, mask)],
                              location={'x': 2, 'y': 2, 'z': 2, 's': -1})
        self.assertStatus(response)
        self.assertEqual({'x': 2, 'y': 2, 'z': 2, 's': -1}, last_location())

    def test_export(self):
        owner = User.objects.get(username='test2')
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)

        self.fake_authentication()
        ws = self.create_writable_stack()
        # A 2x2 square, which is one voxel on scale level one
        block = np.zeros((4, 4, 1), dtype=np.uint32)
        block[0:2, 0:2, 0] = 4
        response = self.write(ws['id'], 0, [((1, 1, 2), None, block, (block != 0).astype(np.uint8))])
        self.assertStatus(response)
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/export'

        response = self.client.get(url)
        self.assertEqual(200, response.status_code)
        self.assertTrue(response.streaming)
        self.assertEqual('application/zip', response['Content-Type'])
        self.assertEqual('attachment; filename="Test_painting.n5.zip"',
                         response['Content-Disposition'])
        archive = zipfile.ZipFile(io.BytesIO(b''.join(response.streaming_content)))
        self.assertIsNone(archive.testzip())

        # All files of the container with the same content
        root = get_writable_stack_path(ws['path'])
        on_disk = {}
        for dirpath, _, filenames in os.walk(root):
            for filename in filenames:
                path = os.path.join(dirpath, filename)
                with open(path, 'rb') as f:
                    on_disk['Test_painting.n5/' + os.path.relpath(path, root)] = f.read()
        self.assertEqual(sorted(on_disk.keys()), sorted(archive.namelist()))
        for name, data in on_disk.items():
            self.assertEqual(data, archive.read(name), name)
        # The painted blocks of all scale levels
        for name in ['volumes/main/s0/1/1/2', 'volumes/main/s1/0/0/2',
                     'volumes/main/s2/attributes.json', 'attributes.json']:
            self.assertIn(f'Test_painting.n5/{name}', archive.namelist())
        self.assertEqual(zipfile.ZIP_STORED,
                         archive.getinfo('Test_painting.n5/volumes/main/s0/1/1/2').compress_type)

        # Others need a share
        self.fake_authentication(username='test1')
        self.assertEqual(403, self.client.get(url).status_code)
        WritableStackShare.objects.create(writable_stack_id=ws['id'], user=other)
        cache.clear()
        response = self.client.get(url)
        self.assertEqual(200, response.status_code)
        self.assertEqual(sorted(on_disk.keys()), sorted(zipfile.ZipFile(
                io.BytesIO(b''.join(response.streaming_content))).namelist()))

    def test_export_locks_writes(self):
        self.fake_authentication()
        # Without written blocks: the transaction lock of a write would be held
        # until the end of the test's transaction.
        ws = self.create_writable_stack()
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/export'

        # Writes take the lock in another connection
        settings = connection.settings_dict
        other = psycopg.connect(dbname=settings['NAME'], user=settings['USER'],
                password=settings['PASSWORD'], host=settings['HOST'] or None,
                port=settings['PORT'] or None, autocommit=True)

        def can_write():
            with other.cursor() as cursor:
                cursor.execute('SELECT pg_try_advisory_lock(%s, %s)',
                               (ADVISORY_LOCK_NAMESPACE, ws['id']))
                locked = cursor.fetchone()[0]
                if locked:
                    cursor.execute('SELECT pg_advisory_unlock(%s, %s)',
                                   (ADVISORY_LOCK_NAMESPACE, ws['id']))
                return locked

        try:
            self.assertTrue(can_write())
            # Not before streaming starts
            response = self.client.get(url)
            self.assertTrue(can_write())
            content = iter(response.streaming_content)
            next(content)
            self.assertFalse(can_write())
            list(content)
            self.assertTrue(can_write())

            # Aborted downloads release the lock too: the WSGI server closes
            # the response, which closes the generator. (Closing a test client
            # response would close the test's database connection.)
            content = stream_n5_zip(get_writable_stack_path(ws['path']), 'test', ws['id'])
            next(content)
            self.assertFalse(can_write())
            content.close()
            self.assertTrue(can_write())
        finally:
            other.close()

    def test_nearest_label(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/nearest-label'

        def nearest(x, y, z):
            response = self.client.get(url, {'x': x, 'y': y, 'z': z})
            self.assertStatus(response)
            return json.loads(response.content.decode('utf-8'))

        # Nothing painted yet
        self.assertEqual({'found': False}, nearest(5, 5, 1))

        # Label 5 at voxel (1, 1, 0) and label 6 at voxel (18, 10, 2)
        block_a = np.zeros((4, 4, 1), dtype=np.uint32)
        block_a[1, 1, 0] = 5
        block_b = np.zeros((4, 4, 1), dtype=np.uint32)
        block_b[2, 2, 0] = 6
        response = self.write(ws['id'], 0, [
            ((0, 0, 0), None, block_a, (block_a != 0).astype(np.uint8)),
            ((4, 2, 2), None, block_b, (block_b != 0).astype(np.uint8)),
        ])
        self.assertStatus(response)
        etags = {tuple(b['grid_position']): b['etag'] for b in
                 json.loads(response.content.decode('utf-8'))['blocks']
                 if b['scale_level'] == 0}

        self.assertEqual({'found': True, 'x': 1, 'y': 1, 'z': 0, 'label': '5'},
                         nearest(0, 0, 0))
        self.assertEqual({'found': True, 'x': 18, 'y': 10, 'z': 2, 'label': '6'},
                         nearest(19.5, 11, 2))
        # Distances are physical: two sections (80 nm) are farther away than
        # 16 x 8 voxels in a section (72 nm).
        self.assertEqual({'found': True, 'x': 1, 'y': 1, 'z': 0, 'label': '5'},
                         nearest(17, 9, 0))

        # Invalid parameters
        response = self.client.get(url, {'x': 1, 'y': 'a'})
        self.assertEqual(400, response.status_code)

        # Erased blocks still exist, but have no labels.
        zeros = np.zeros((4, 4, 1), dtype=np.uint32)
        response = self.write(ws['id'], 0, [
            ((0, 0, 0), etags[(0, 0, 0)], zeros, (block_a != 0).astype(np.uint8)),
            ((4, 2, 2), etags[(4, 2, 2)], zeros, (block_b != 0).astype(np.uint8)),
        ])
        self.assertStatus(response)
        self.assertEqual({'found': False}, nearest(0, 0, 0))

        # Other users need a share.
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        self.fake_authentication(username='test1')
        response = self.client.get(url, {'x': 0, 'y': 0, 'z': 0})
        self.assertEqual(403, response.status_code)
        WritableStackShare.objects.create(writable_stack_id=ws['id'], user=other)
        self.assertEqual({'found': False}, nearest(0, 0, 0))

    def paint_voxels(self, ws, voxels, dtype='uint32'):
        """Paint a {(x, y, z): label} dict on scale level zero."""
        by_block = {}
        for (x, y, z), value in voxels.items():
            by_block.setdefault((x // 4, y // 4, z), []).append((x % 4, y % 4, value))
        blocks = []
        for position, values in by_block.items():
            block = np.zeros((4, 4, 1), dtype=np.dtype(dtype))
            mask = np.zeros((4, 4, 1), dtype=np.uint8)
            for x, y, value in values:
                block[x, y, 0] = value
                mask[x, y, 0] = 1
            blocks.append((position, None, block, mask))
        response = self.write(ws['id'], 0, blocks, dtype)
        self.assertStatus(response)

    def test_merge_labels(self):
        self.fake_authentication()
        merged = self.create_writable_stack()
        expected = self.create_writable_stack()
        url = f'/{self.test_project_id}/writable-stacks/{merged["id"]}/merge-labels'

        # Label 7 in two blocks and two sections. In the 2x2 group at (4, 4),
        # 7 is the most frequent label before the merge and 9 afterwards.
        voxels = {(0, 0, 0): 7, (1, 0, 0): 7, (4, 4, 0): 7, (5, 4, 0): 7,
                  (4, 5, 0): 3, (5, 5, 0): 9, (13, 9, 2): 7, (14, 9, 2): 9}
        self.paint_voxels(merged, voxels)
        self.paint_voxels(expected, {c: (9 if v == 7 else v) for c, v in voxels.items()})
        self.assertEqual(7, self.read_level(merged, 1)[2, 2, 0])

        response = self.client.post(url, {'source': '7', 'target': '9'})
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertEqual(5, result['n_changed_voxels'])
        self.assertGreater(result['n_changed_blocks'], 0)

        # All scale levels are the same as if 9 had been painted directly.
        for level in range(3):
            np.testing.assert_array_equal(self.read_level(expected, level),
                                          self.read_level(merged, level))
        self.assertEqual(0, (self.read_level(merged, 0) == 7).sum())
        self.assertEqual(9, self.read_level(merged, 1)[2, 2, 0])

        # Nothing left to merge
        response = self.client.post(url, {'source': '7', 'target': '9'})
        self.assertStatus(response)
        self.assertEqual(0, json.loads(response.content.decode('utf-8'))['n_changed_voxels'])

        # Invalid label values
        for params in ({'source': '0', 'target': '9'}, {'source': '9', 'target': '9'},
                       {'source': 'a', 'target': '9'}, {'source': '7'}):
            self.assertEqual(400, self.client.post(url, params).status_code, params)
        small = self.create_writable_stack(dtype='uint8')
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{small["id"]}/merge-labels',
                                    {'source': '300', 'target': '9'})
        self.assertEqual(400, response.status_code)

        # Only the owner can merge, also if the writable stack is shared.
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        assign_perm('can_annotate', other, project)
        WritableStackShare.objects.create(writable_stack_id=merged['id'], user=other)
        self.fake_authentication(username='test1')
        response = self.client.post(url, {'source': '9', 'target': '3'})
        self.assertEqual(403, response.status_code)
