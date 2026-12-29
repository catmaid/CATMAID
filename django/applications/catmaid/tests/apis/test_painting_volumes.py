# -*- coding: utf-8 -*-

import json
import os
import tempfile
from pathlib import Path
from unittest import mock

import numpy as np
import trimesh

try:
    import pyn5
except ImportError:
    # Optional dependency, not available for PyPy
    pyn5 = None

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from guardian.shortcuts import assign_perm

from catmaid.control import painting_volumes
from catmaid.control.painting_volumes import (clean_mask, create_mesh,
        mask_convex_hull, mask_to_mesh, simplify_planar)
from catmaid.control.writable_stack import get_writable_stack_path
from catmaid.fields import Double3D, Integer3D
from catmaid.models import (ClassInstance, Message, Project, ProjectStack,
        Stack, User, Volume, WritableStack, WritableStackShare)
from catmaid.n5 import label_mode

from .common import CatmaidApiTestCase
from .test_writable_stacks import encode_n5_block


def closed_manifold(vertices, faces):
    """Whether each edge of a mesh is shared by exactly two triangles, which
    are consistently oriented."""
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    edges = np.sort(mesh.edges, axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return bool(np.all(counts == 2) and mesh.is_winding_consistent and mesh.volume > 0)


@override_settings(MEDIA_ROOT=Path(tempfile.TemporaryDirectory().name), CELERY_BROKER_URL=None)
class PaintingVolumesApiTests(CatmaidApiTestCase):

    def setUp(self):
        super().setUp()
        cache.clear()
        # A small stack with three scale levels, translated in the project
        self.stack = Stack.objects.create(title='Painting test stack',
                dimension=Integer3D(20, 12, 3), resolution=Double3D(4, 4, 40),
                downsample_factors=[Integer3D(1, 1, 1), Integer3D(2, 2, 1),
                                    Integer3D(4, 4, 1)])
        ProjectStack.objects.create(project_id=self.test_project_id,
                                    stack=self.stack, translation=Double3D(100, 200, 1000))

    def add_box(self, title, lo, hi):
        response = self.client.post(f'/{self.test_project_id}/volumes/add', {
            'type': 'box', 'title': title,
            'min_x': lo[0], 'min_y': lo[1], 'min_z': lo[2],
            'max_x': hi[0], 'max_y': hi[1], 'max_z': hi[2],
        })
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))['volume_id']

    def read_level(self, ws, level):
        if pyn5 is None:
            self.skipTest('pyn5 is not installed')
        root = get_writable_stack_path(ws['path'])
        dataset = pyn5.open(root, f'volumes/main/s{level}', ws['metadata']['dtype'].upper(), True)
        attrs = json.load(open(os.path.join(root, f'volumes/main/s{level}', 'attributes.json')))
        return dataset.read_ndarray([0, 0, 0], attrs['dimensions'])

    def export(self, volume_ids, **params):
        data = {'volume_ids': volume_ids, 'stack_id': self.stack.id, 'name': 'Export'}
        data.update(params)
        return self.client.post(f'/{self.test_project_id}/writable-stacks/from-volumes', data)

    def create_writable_stack(self):
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/', {
            'stack_id': self.stack.id,
            'name': 'Test painting',
            'metadata': json.dumps({'block_size': [4, 4, 1]}),
        })
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))

    def paint_voxels(self, ws, voxels):
        """Paint a {(x, y, z): label} dict on scale level zero."""
        by_block = {}
        for (x, y, z), value in voxels.items():
            by_block.setdefault((x // 4, y // 4, z), []).append((x % 4, y % 4, value))
        blocks = []
        data = {'scale_level': 0}
        for i, (position, values) in enumerate(by_block.items()):
            block = np.zeros((4, 4, 1), dtype=np.uint32)
            mask = np.zeros((4, 4, 1), dtype=np.uint8)
            for x, y, value in values:
                block[x, y, 0] = value
                mask[x, y, 0] = 1
            blocks.append({'grid_position': list(position), 'etag': None})
            data[f'block{i}'] = SimpleUploadedFile(f'block{i}', encode_n5_block(block, 'uint32'))
            data[f'mask{i}'] = SimpleUploadedFile(f'mask{i}', encode_n5_block(mask, 'uint8'))
        data['blocks'] = json.dumps(blocks)
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/blocks', data)
        self.assertStatus(response)

    def mesh(self, ws, **params):
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/mesh', params)
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))

    def test_mask_to_mesh(self):
        rng = np.random.default_rng(42)
        for _ in range(10):
            mask = rng.random((6, 5, 4)) < 0.5
            vertices, faces = mask_to_mesh(mask)
            self.assertTrue(closed_manifold(vertices, faces))
        # A single voxel is an octahedron of tetrahedra faces around its center.
        vertices, faces = mask_to_mesh(np.ones((1, 1, 1), dtype=bool))
        self.assertTrue(closed_manifold(vertices, faces))
        np.testing.assert_array_equal([[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]],
                                      [vertices.min(axis=0), vertices.max(axis=0)])
        # The convex hull includes the whole voxels.
        mask = np.zeros((3, 3, 3), dtype=bool)
        mask[0, 0, 0] = mask[2, 1, 2] = True
        vertices, faces = mask_convex_hull(mask)
        hull = trimesh.Trimesh(vertices=vertices, faces=faces)
        self.assertTrue(hull.is_watertight)
        np.testing.assert_array_equal([[-0.5, -0.5, -0.5], [2.5, 1.5, 2.5]], hull.bounds)

    def test_simplify_planar(self):
        # Marching cubes bevels the edges and corners of a box, its flat
        # regions need only a few triangles (here 44 instead of 312).
        box = np.ones((8, 5, 3), dtype=bool)
        vertices, faces = mask_to_mesh(box)
        simple_vertices, simple_faces = simplify_planar(vertices, faces)
        self.assertTrue(closed_manifold(simple_vertices, simple_faces))
        self.assertLess(len(simple_faces), len(faces) / 5)
        before = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        after = trimesh.Trimesh(vertices=simple_vertices, faces=simple_faces, process=False)
        self.assertAlmostEqual(before.volume, after.volume)
        np.testing.assert_allclose(before.bounds, after.bounds)
        # Vertices aren't moved.
        self.assertTrue(set(map(tuple, simple_vertices.tolist())) <=
                        set(map(tuple, vertices.tolist())))

        # Curved, smoothed surfaces stay the same, random shapes stay closed
        # and keep their volume.
        ball = (np.mgrid[-4:5, -4:5, -4:5] ** 2).sum(axis=0) <= 16
        mesh = create_mesh(ball, smoothing=4)
        self.assertEqual(len(mesh.faces), len(create_mesh(ball, smoothing=4, simplify=True).faces))
        rng = np.random.default_rng(7)
        for _ in range(10):
            mask = rng.random((5, 4, 3)) < 0.6
            mesh = create_mesh(mask)
            simple = create_mesh(mask, simplify=True)
            self.assertTrue(closed_manifold(simple.vertices, simple.faces))
            self.assertAlmostEqual(mesh.volume, simple.volume)

    def test_clean_mask(self):
        mask = np.zeros((7, 7, 3), dtype=bool)
        mask[1:4, 1:4, 0] = True     # A ring of 8 voxels around a hole
        mask[2, 2, 0] = False
        mask[6, 6, 2] = True         # A single voxel
        cleaned, offset, stats = clean_mask(mask)
        self.assertEqual(9, cleaned.sum())
        self.assertEqual({'n_objects': 2, 'n_kept_objects': 2}, stats)
        np.testing.assert_array_equal([1, 1, 0], offset)
        cleaned, offset, stats = clean_mask(mask, largest_only=True)
        self.assertEqual(8, cleaned.sum())
        self.assertEqual((3, 3, 1), cleaned.shape)
        self.assertEqual({'n_objects': 2, 'n_kept_objects': 1}, stats)
        cleaned, _, _ = clean_mask(mask, min_size=2, fill_holes='section')
        self.assertEqual(9, cleaned.sum())
        # The hole isn't enclosed in 3D.
        cleaned, _, _ = clean_mask(mask, min_size=2, fill_holes='3d')
        self.assertEqual(8, cleaned.sum())

    def test_volumes_to_painting_layer(self):
        self.fake_authentication()
        # In stack coordinates: X 2-10, Y 2-6, Z -0.5-2.5, i.e. voxels 2-9,
        # 2-5 and 0-2.
        box_a = self.add_box('Box A', (108, 208, 980), (140, 224, 1100))
        # Voxels 8-15, 4-9 and section 1, over A in four voxels
        box_b = self.add_box('Box B', (132, 216, 1020), (164, 240, 1060))
        n_layers = WritableStack.objects.count()

        response = self.export([box_a, box_b])
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertEqual(1, len(result['writable_stacks']))
        self.assertFalse(result['background'])
        ws = result['writable_stacks'][0]
        self.assertNotIn('status', ws['metadata'])
        self.assertEqual([96, 48], [v['n_voxels'] for v in ws['metadata']['source_volumes']])
        self.assertEqual('Export', ws['name'])
        self.assertEqual('label', ws['metadata']['type'])
        self.assertEqual('uint32', ws['metadata']['dtype'])
        self.assertEqual([box_a, box_b], [v['volume_id'] for v in result['volumes']])
        self.assertEqual([96, 48], [v['n_voxels'] for v in result['volumes']])
        label_a, label_b = [int(v['label']) for v in result['volumes']]

        # Each volume got a label of the label space, named after it.
        response = self.client.get(f'/{self.test_project_id}/stacks/{self.stack.id}/label-space')
        labels = {label['id']: label['name'] for label in
                  json.loads(response.content.decode('utf-8'))['labels']}
        self.assertEqual({label_a: 'Box A', label_b: 'Box B'}, labels)

        s0 = self.read_level(ws, 0)
        expected = np.zeros((20, 12, 3), dtype=np.uint32)
        expected[2:10, 2:6, 0:3] = label_a
        expected[8:16, 4:10, 1] = label_b
        np.testing.assert_array_equal(expected, s0)

        # Coarser scale levels are computed like for painting.
        for level in (1, 2):
            fine = self.read_level(ws, level - 1)
            coarse = self.read_level(ws, level)
            sx, sy, sz = coarse.shape
            groups = fine[:sx * 2, :sy * 2].reshape(sx, 2, sy, 2, sz) \
                    .transpose(0, 2, 4, 1, 3).reshape(-1, 4)
            valid = np.ones_like(groups, dtype=bool)
            np.testing.assert_array_equal(label_mode(groups, valid).reshape(sx, sy, sz), coarse)

        # One raw painting layer per volume, with own labels
        self.assertEqual([256, 256, 1], ws['metadata']['block_size'])
        response = self.export([box_b, box_a], type='raw', separate='true', name='Raw',
                               block_size=[4, 2, 1])
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertEqual([[4, 2, 1]] * 2, [w['metadata']['block_size'] for w in result['writable_stacks']])
        self.assertEqual(['Raw Box B', 'Raw Box A'], [w['name'] for w in result['writable_stacks']])
        for ws, name, count in zip(result['writable_stacks'], ('Box B', 'Box A'), (48, 96)):
            self.assertEqual('raw', ws['metadata']['type'])
            self.assertEqual('uint8', ws['metadata']['dtype'])
            self.assertEqual([{'value': '1', 'name': name, 'color': '#e6194b'}],
                             ws['metadata']['labels'])
            self.assertEqual(count, (self.read_level(ws, 0) == 1).sum())
        self.assertEqual(n_layers + 3, WritableStack.objects.count())

        # Volumes outside of the stack give empty painting layers.
        outside = self.add_box('Outside', (0, 0, 0), (50, 50, 50))
        response = self.export([outside])
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertEqual(0, result['volumes'][0]['n_voxels'])
        self.assertEqual(0, self.read_level(result['writable_stacks'][0], 0).sum())

        # Errors don't leave painting layers behind.
        n_layers = WritableStack.objects.count()
        n_folders = len(os.listdir(get_writable_stack_path(str(self.test_project_id))))
        self.assertEqual(400, self.export([box_a, 999999]).status_code)
        self.assertEqual(400, self.export([]).status_code)
        self.assertEqual(400, self.export([box_a], type='other').status_code)
        self.assertEqual(400, self.export([box_a], block_size=[4, 0, 1]).status_code)
        self.assertEqual(400, self.export([box_a], block_size=[4, 4]).status_code)
        with override_settings(WRITABLE_STACK_MAX_EXPORT_VOXELS=100):
            self.assertEqual(400, self.export([box_a, box_b]).status_code)
            self.assertStatus(self.export([box_a], separate='true'))
            n_layers += 1
            n_folders += 1
        self.assertEqual(n_layers, WritableStack.objects.count())
        self.assertEqual(n_folders, len(os.listdir(get_writable_stack_path(str(self.test_project_id)))))
        other_stack = Stack.objects.create(title='Not linked',
                dimension=Integer3D(20, 12, 3), resolution=Double3D(4, 4, 40))
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/from-volumes', {
            'volume_ids': [box_a], 'stack_id': other_stack.id, 'name': 'Export'})
        self.assertEqual(404, response.status_code)

    def test_painting_layer_mesh(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        voxels = {}
        # A 3x3 square in sections 0 and 1 and a single voxel, all label 5
        for x in range(1, 4):
            for y in range(1, 4):
                voxels[(x, y, 0)] = voxels[(x, y, 1)] = 5
        voxels[(15, 9, 2)] = 5
        voxels[(10, 5, 1)] = 6
        self.paint_voxels(ws, voxels)

        result = self.mesh(ws, label='5', scale_level=0)
        self.assertEqual(0, result['scale_level'])
        self.assertEqual(19, result['n_voxels'])
        self.assertEqual(2, result['n_objects'])
        self.assertTrue(result['watertight'])
        vertices, faces = result['mesh']
        self.assertTrue(closed_manifold(vertices, faces))

        # Only the largest object, in project coordinates. Surface vertices
        # are halfway between voxel centers inside and outside.
        result = self.mesh(ws, label='5', largest_only='true')
        self.assertEqual(0, result['scale_level'])
        self.assertEqual(18, result['n_voxels'])
        self.assertEqual(1, result['n_kept_objects'])
        vertices = np.array(result['mesh'][0])
        np.testing.assert_allclose([[104, 204, 980], [116, 216, 1060]],
                                   [vertices.min(axis=0), vertices.max(axis=0)])
        result = self.mesh(ws, label='5', min_size=2, smoothing=4)
        self.assertEqual(18, result['n_voxels'])
        self.assertTrue(closed_manifold(*result['mesh']))

        # Flat regions are simplified by default.
        simple = self.mesh(ws, label='5', largest_only='true')
        full = self.mesh(ws, label='5', largest_only='true', simplify='false')
        self.assertLess(len(simple['mesh'][1]), len(full['mesh'][1]))
        self.assertTrue(closed_manifold(*simple['mesh']))
        self.assertAlmostEqual(trimesh.Trimesh(*full['mesh']).volume,
                               trimesh.Trimesh(*simple['mesh']).volume, places=3)

        # The convex hull includes the whole voxels.
        result = self.mesh(ws, label='5', largest_only='true', method='convexhull')
        hull = trimesh.Trimesh(*result['mesh'])
        self.assertTrue(hull.is_watertight)
        np.testing.assert_allclose([[104, 204, 980], [116, 216, 1060]], hull.bounds)
        self.assertAlmostEqual(12 * 12 * 80, hull.volume)

        # Any label, on scale level 1
        self.assertEqual(20, self.mesh(ws)['n_voxels'])
        result = self.mesh(ws, scale_level=1)
        self.assertEqual(1, result['scale_level'])
        self.assertEqual(np.count_nonzero(self.read_level(ws, 1)), result['n_voxels'])

        # Closing connects sections 0 and 2 through the center of section 1,
        # the only voxel there whose six neighbors all get dilated.
        gap = self.create_writable_stack()
        self.paint_voxels(gap, {(x, y, z): 9 for x in range(1, 4) for y in range(1, 4)
                                for z in (0, 2)})
        self.assertEqual(2, self.mesh(gap)['n_objects'])
        result = self.mesh(gap, closing=1)
        self.assertEqual(1, result['n_objects'])
        self.assertEqual(19, result['n_voxels'])

        # Nothing painted with this label: an empty mesh
        result = self.mesh(ws, label='7')
        self.assertEqual(0, result['n_voxels'])
        self.assertEqual([[], []], result['mesh'])

        for params in ({'label': '0'}, {'method': 'other'}, {'fill_holes': 'x'},
                       {'scale_level': '3'}, {'closing': '-1'}):
            response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/mesh', params)
            self.assertEqual(400, response.status_code, params)

        with override_settings(WRITABLE_STACK_MAX_MESH_VOXELS=10):
            response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/mesh',
                                       {'scale_level': 0})
            self.assertEqual(400, response.status_code)

        # Users it is shared with can create meshes, others can't.
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        self.fake_authentication(username='test1')
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/mesh')
        self.assertEqual(403, response.status_code)
        WritableStackShare.objects.create(writable_stack_id=ws['id'], user=other)
        self.assertEqual(20, self.mesh(ws)['n_voxels'])

    def test_background_export(self):
        self.fake_authentication()
        box_a = self.add_box('Box A', (108, 208, 980), (140, 224, 1100))
        box_b = self.add_box('Box B', (132, 216, 1020), (164, 240, 1060))
        task = painting_volumes.rasterize_writable_stack_task

        # Big exports are rasterized by a Celery task.
        with override_settings(WRITABLE_STACK_SYNC_EXPORT_VOXELS=100), \
                mock.patch.object(task, 'apply_async') as apply_async:
            response = self.export([box_a, box_b])
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))
        self.assertTrue(result['background'])
        self.assertEqual([None, None], [v['n_voxels'] for v in result['volumes']])
        ws = result['writable_stacks'][0]
        self.assertEqual('rasterizing', ws['metadata']['status'])
        apply_async.assert_called_once_with((ws['id'], self.test_user_id), retry=False)

        # Until it is done, the data can't be changed.
        response = self.client.post(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/merge-labels',
                                    {'source': '1', 'target': '2'})
        self.assertEqual(400, response.status_code)

        n_messages = Message.objects.filter(user_id=self.test_user_id).count()
        task(ws['id'], self.test_user_id)
        response = self.client.get(f'/{self.test_project_id}/writable-stacks/{ws["id"]}/')
        ws = json.loads(response.content.decode('utf-8'))
        self.assertNotIn('status', ws['metadata'])
        self.assertEqual([96, 48], [v['n_voxels'] for v in ws['metadata']['source_volumes']])
        label_a, label_b = [int(v['label']) for v in result['volumes']]
        expected = np.zeros((20, 12, 3), dtype=np.uint32)
        expected[2:10, 2:6, 0:3] = label_a
        expected[8:16, 4:10, 1] = label_b
        np.testing.assert_array_equal(expected, self.read_level(ws, 0))
        message = Message.objects.filter(user_id=self.test_user_id).order_by('-id').first()
        self.assertEqual(n_messages + 1, Message.objects.filter(user_id=self.test_user_id).count())
        self.assertEqual('Painting layer created', message.title)

        # If the task fails, the painting layer and its labels are deleted.
        with override_settings(WRITABLE_STACK_SYNC_EXPORT_VOXELS=100), \
                mock.patch.object(task, 'apply_async'):
            response = self.export([box_a], name='Failing')
        failing = json.loads(response.content.decode('utf-8'))
        ws_id = failing['writable_stacks'][0]['id']
        failing_label = int(failing['volumes'][0]['label'])
        root = get_writable_stack_path(failing['writable_stacks'][0]['path'])
        self.assertTrue(os.path.isdir(root))
        Volume.objects.filter(pk=box_a).delete()
        task(ws_id, self.test_user_id)
        self.assertFalse(WritableStack.objects.filter(pk=ws_id).exists())
        self.assertFalse(ClassInstance.objects.filter(pk=failing_label).exists())
        self.assertFalse(os.path.exists(root))
        message = Message.objects.filter(user_id=self.test_user_id).order_by('-id').first()
        self.assertEqual('Painting layer could not be created', message.title)
        self.assertIn('Unknown volumes', message.text)

        # Without Celery, nothing is created.
        n_layers = WritableStack.objects.count()
        with override_settings(WRITABLE_STACK_SYNC_EXPORT_VOXELS=10), \
                mock.patch.object(task, 'apply_async', side_effect=OSError('No broker')):
            response = self.export([box_b])
        self.assertNotEqual(200, response.status_code)
        self.assertIn('Celery', response.content.decode('utf-8'))
        self.assertEqual(n_layers, WritableStack.objects.count())

    def test_background_mesh_volume(self):
        self.fake_authentication()
        ws = self.create_writable_stack()
        self.paint_voxels(ws, {(x, y, z): 5 for x in range(1, 4) for y in range(1, 4)
                               for z in (0, 1)})
        task = painting_volumes.create_mesh_volume_task
        url = f'/{self.test_project_id}/writable-stacks/{ws["id"]}/mesh-volume'

        with mock.patch.object(task, 'apply_async') as apply_async:
            response = self.client.post(url, {'name': 'From painting', 'label': '5',
                                              'smoothing': '2', 'largest_only': 'true'})
        self.assertStatus(response)
        args = apply_async.call_args[0][0]
        self.assertEqual((self.test_project_id, self.test_user_id, ws['id']), args[:3])
        self.assertEqual(5, args[3]['label'])
        self.assertTrue(args[3]['largest_only'])
        self.assertEqual(('From painting', ''), args[4:])

        task(*args)
        volume = Volume.objects.get(project_id=self.test_project_id, name='From painting')
        response = self.client.get(f'/{self.test_project_id}/volumes/{volume.id}/')
        bbox = json.loads(response.content.decode('utf-8'))['bbox']
        self.assertLess(abs(bbox['min']['x'] - 104), 1)
        self.assertLess(abs(bbox['max']['z'] - 1060), 5)
        # Saving computes area, volume and watertightness.
        self.assertTrue(volume.watertight)
        message = Message.objects.filter(user_id=self.test_user_id).order_by('-id').first()
        self.assertEqual('Volume created', message.title)

        # Errors are reported as message.
        task(self.test_project_id, self.test_user_id, ws['id'], dict(args[3], label=7),
             'Nothing', '')
        self.assertFalse(Volume.objects.filter(name='Nothing').exists())
        message = Message.objects.filter(user_id=self.test_user_id).order_by('-id').first()
        self.assertEqual('Volume could not be created', message.title)

        for params in ({'label': '5'}, {'name': 'x', 'method': 'other'},
                       {'name': 'x', 'scale_level': '9'}):
            with mock.patch.object(task, 'apply_async') as apply_async:
                self.assertEqual(400, self.client.post(url, params).status_code, params)
            apply_async.assert_not_called()
        with mock.patch.object(task, 'apply_async', side_effect=OSError('No broker')):
            response = self.client.post(url, {'name': 'x'})
        self.assertNotEqual(200, response.status_code)
