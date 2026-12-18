# -*- coding: utf-8 -*-

import json

import numpy as np
import trimesh

from guardian.shortcuts import assign_perm

from catmaid.control.volume_repair import check_mesh, fill_boundary_loops, repair_mesh
from catmaid.models import Project, User, Volume

from .common import CatmaidApiTestCase


def box_mesh(lo, hi):
    box = trimesh.creation.box(bounds=[lo, hi])
    return np.asarray(box.vertices), np.asarray(box.faces)


def without_side(vertices, faces):
    """The faces of a box without its two triangles at minimum X."""
    on_side = np.all(np.isclose(vertices[faces][:, :, 0], vertices[:, 0].min()), axis=1)
    return faces[~on_side]


class VolumeRepairApiTests(CatmaidApiTestCase):

    def add_mesh(self, title, vertices, faces):
        response = self.client.post(f'/{self.test_project_id}/volumes/add', {
            'type': 'trimesh',
            'title': title,
            'mesh': json.dumps([np.asarray(vertices).tolist(), np.asarray(faces).tolist()]),
        })
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))['volume_id']

    def fix(self, volume_ids, **params):
        data = {'volume_ids': volume_ids}
        data.update(params)
        return self.client.post(f'/{self.test_project_id}/volumes/fix', data)

    def test_check_and_fill(self):
        vertices, faces = box_mesh([0, 0, 0], [10, 10, 10])
        self.assertTrue(check_mesh(vertices, faces)['closed'])
        # Without the two triangles of one side, there is one hole.
        open_faces = without_side(vertices, faces)
        check = check_mesh(vertices, open_faces)
        self.assertFalse(check['closed'])
        self.assertEqual(4, check['n_open_edges'])
        filled_vertices, filled_faces, n_holes = fill_boundary_loops(vertices, open_faces)
        self.assertEqual(1, n_holes)
        self.assertTrue(check_mesh(filled_vertices, filled_faces)['closed'])

    def test_repair_mesh(self):
        vertices, faces = box_mesh([0, 0, 0], [10, 10, 10])
        # Closed meshes don't change.
        mesh, info = repair_mesh(vertices, faces)
        self.assertIsNone(mesh)
        self.assertEqual('none', info['method'])

        # A missing side, a duplicate and a flipped triangle are fixed
        # locally, without changing the shape.
        broken = without_side(vertices, faces)
        broken = np.vstack([broken, broken[5:6]])
        broken[0] = broken[0][::-1]
        mesh, info = repair_mesh(vertices, broken)
        self.assertEqual('local', info['method'])
        self.assertEqual(1, info['n_filled_holes'])
        self.assertTrue(info['after']['closed'])
        self.assertAlmostEqual(1000, mesh.volume)

        # Two boxes that touch along an edge (shared by four triangles) are
        # rebuilt from voxels.
        v2, f2 = box_mesh([10, 10, 0], [20, 20, 10])
        both_vertices = np.vstack([vertices, v2])
        both_faces = np.vstack([faces, f2 + len(vertices)])
        merged = trimesh.Trimesh(both_vertices, both_faces, process=True)
        self.assertGreater(check_mesh(merged.vertices, merged.faces)['n_non_manifold_edges'], 0)
        mesh, info = repair_mesh(merged.vertices, merged.faces, voxel_size=1, smoothing=0)
        self.assertEqual('voxels', info['method'])
        self.assertEqual(1, info['voxel_size'])
        self.assertTrue(info['after']['closed'])
        # Faces are halfway between voxel centers, the boxes keep their size.
        np.testing.assert_allclose([[0, 0, 0], [20, 20, 10]], mesh.bounds)
        self.assertAlmostEqual(2000, mesh.volume, delta=50)
        # Simplification merges the flat sides.
        self.assertLess(info['after']['n_faces'], 500)

    def test_fix_volumes(self):
        self.fake_authentication()
        vertices, faces = box_mesh([0, 0, 0], [10, 10, 10])
        closed = self.add_mesh('Closed', vertices, faces)
        broken = self.add_mesh('Broken', vertices, without_side(vertices, faces))

        response = self.fix([closed, broken])
        self.assertStatus(response)
        results = json.loads(response.content.decode('utf-8'))['volumes']
        self.assertEqual(['none', 'local'], [r['method'] for r in results])
        self.assertIsNone(results[0]['new_volume_id'])
        copy_id = results[1]['new_volume_id']
        self.assertNotEqual(broken, copy_id)
        copy = Volume.objects.get(pk=copy_id)
        self.assertEqual('Broken (fixed)', copy.name)
        self.assertTrue(copy.watertight)
        self.assertFalse(Volume.objects.get(pk=broken).watertight)

        # Replace the volume itself
        response = self.fix([broken], mode='replace')
        self.assertStatus(response)
        result = json.loads(response.content.decode('utf-8'))['volumes'][0]
        self.assertEqual(broken, result['new_volume_id'])
        volume = Volume.objects.get(pk=broken)
        self.assertEqual('Broken', volume.name)
        self.assertTrue(volume.watertight)

        # Volumes that can't be rebuilt are reported, the others are repaired.
        v2, f2 = box_mesh([10, 10, 0], [20, 20, 10])
        touching = trimesh.Trimesh(np.vstack([vertices, v2]),
                                   np.vstack([faces, f2 + len(vertices)]), process=True)
        touching_id = self.add_mesh('Touching', touching.vertices, touching.faces)
        response = self.fix([touching_id, broken], voxel_size='100')
        self.assertStatus(response)
        results = json.loads(response.content.decode('utf-8'))['volumes']
        self.assertIn('No voxels', results[0]['error'])
        self.assertIsNone(results[0]['new_volume_id'])
        self.assertEqual('none', results[1]['method'])

        for params in ({'mode': 'other'}, {'voxel_size': '-1'}, {'voxel_size': 'a'}):
            self.assertEqual(400, self.fix([broken], **params).status_code, params)
        self.assertEqual(400, self.fix([999999]).status_code)

        # Replacing needs permission to edit the volumes, copies don't.
        other_broken = self.add_mesh('Other broken', vertices, without_side(vertices, faces))
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', other, project)
        assign_perm('can_annotate', other, project)
        self.fake_authentication(username='test1')
        self.assertEqual(403, self.fix([other_broken], mode='replace').status_code)
        self.assertStatus(self.fix([other_broken]))
