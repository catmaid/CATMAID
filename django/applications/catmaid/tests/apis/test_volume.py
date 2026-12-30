# -*- coding: utf-8 -*-

import json
import os

import datetime

from dateutil.parser import parse as parse_date
from dateutil.tz import tzutc

from django.db import connection
from guardian.shortcuts import assign_perm

from .common import CatmaidApiTestCase
from catmaid.models import Project, User, Volume
from catmaid.control.volume import BoxVolume, TriangleMeshVolume


FIXTURE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'fixtures')
CUBE_PATH = os.path.join(FIXTURE_DIR, 'cube.stl')


class VolumeTests(CatmaidApiTestCase):

    def setUp(self):
        super().setUp()
        self.test_vol_1_box = BoxVolume(
            self.test_project_id, self.test_user_id,
            {
                'title': 'Test volume 1',
                'type': 'box',
                'comment': 'Comment on test volume 1',
                'min_x': -1,
                'min_y': -1,
                'min_z': -1,
                'max_x': 1,
                'max_y': 1,
                'max_z': 1
            }
        )
        self.test_vol_1_id = self.test_vol_1_box.save()

        cursor = connection.cursor()
        cursor.execute("""
            SELECT row_to_json(v) FROM (
                SELECT id, project_id, name, comment, user_id, editor_id,
                    creation_time, edition_time, Box3D(geometry) as bbox,
                    ST_Asx3D(geometry) as geometry
                FROM catmaid_volume v
            ) v
        """)
        self.test_vol_1_data = cursor.fetchall()[0][0]
        self.test_vol_1_data['creation_time'] = parse_date(self.test_vol_1_data['creation_time'])
        self.test_vol_1_data['edition_time'] = parse_date(self.test_vol_1_data['edition_time'])

    def test_volume_edit_title_only(self):
        self.fake_authentication()
        # Change title only
        response = self.client.post(
            f'/{self.test_project_id}/volumes/{self.test_vol_1_id}/', {'title': 'New title'},
        )
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, {
            'success': True,
            'volume_id': self.test_vol_1_id
        })
        cursor = connection.cursor()
        cursor.execute("""
            SELECT user_id, project_id, creation_time, editor_id, edition_time,
                name, comment, ST_Asx3D(geometry)
            FROM catmaid_volume
        """)
        rows = cursor.fetchall()
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row[0], self.test_user_id)
        self.assertEqual(row[1], self.test_project_id)
        self.assertTrue(abs(row[2] - self.test_vol_1_data['creation_time']) < datetime.timedelta(microseconds=1))
        self.assertEqual(row[3], self.test_user_id)
        # Edition time should be different, but needs to be set in a different
        # transaction.
        # self.assertTrue(abs(row[4] - self.test_vol_1_data['edition_time']) > datetime.timedelta(microseconds=1))
        self.assertEqual(row[5], 'New title')
        self.assertEqual(row[6], self.test_vol_1_data['comment'])
        self.assertEqual(row[7], self.test_vol_1_data['geometry'])

    def test_volume_edit_geometry(self):
        # The mesh of a volume can be replaced, other properties stay.
        volume_id = TriangleMeshVolume(self.test_project_id, self.test_user_id, {
            'id': self.test_vol_1_id,
            'type': 'trimesh',
            'mesh': [[[0, 0, 0], [4, 0, 0], [0, 4, 0], [0, 0, 4]],
                     [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]],
        }).save()
        self.assertEqual(self.test_vol_1_id, volume_id)
        volume = Volume.objects.get(pk=self.test_vol_1_id)
        self.assertEqual('Test volume 1', volume.name)
        self.assertTrue(volume.watertight)
        # Stored as float32
        self.assertAlmostEqual(64 / 6, volume.volume, places=5)

    def volume_bbox(self, volume_id):
        response = self.client.get(f'/{self.test_project_id}/volumes/{volume_id}/')
        self.assertStatus(response)
        bbox = json.loads(response.content.decode('utf-8'))['bbox']
        return [[bbox['min'][c] for c in 'xyz'], [bbox['max'][c] for c in 'xyz']]

    def test_volume_edit_box_geometry(self):
        self.fake_authentication()
        url = f'/{self.test_project_id}/volumes/{self.test_vol_1_id}/'
        box = {'type': 'box', 'min_x': 0, 'min_y': 2, 'min_z': 3,
               'max_x': 10, 'max_y': 20, 'max_z': 30}

        # Without update_geometry, the geometry stays, e.g. for clients that
        # send the bounding box with a new name.
        response = self.client.post(url, dict(box, title='Renamed'))
        self.assertStatus(response)
        self.assertEqual([[-1, -1, -1], [1, 1, 1]], self.volume_bbox(self.test_vol_1_id))
        self.assertEqual('Renamed', Volume.objects.get(pk=self.test_vol_1_id).name)

        response = self.client.post(url, dict(box, update_geometry='true'))
        self.assertStatus(response)
        self.assertEqual([[0, 2, 3], [10, 20, 30]], self.volume_bbox(self.test_vol_1_id))
        volume = Volume.objects.get(pk=self.test_vol_1_id)
        self.assertEqual('Renamed', volume.name)
        self.assertAlmostEqual(10 * 18 * 27, volume.volume, places=2)

        # Incomplete or missing geometries fail, nothing changes.
        incomplete = dict(box, update_geometry='true')
        del incomplete['max_z']
        for params in (incomplete, {'update_geometry': 'true', 'type': 'trimesh'},
                       {'update_geometry': 'true'}):
            self.assertEqual(400, self.client.post(url, params).status_code, params)
        self.assertEqual([[0, 2, 3], [10, 20, 30]], self.volume_bbox(self.test_vol_1_id))

        # A mesh replaces the box.
        response = self.client.post(url, {'update_geometry': 'true', 'type': 'trimesh',
            'mesh': json.dumps([[[0, 0, 0], [4, 0, 0], [0, 4, 0], [0, 0, 4]],
                                [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]])})
        self.assertStatus(response)
        self.assertEqual([[0, 0, 0], [4, 4, 4]], self.volume_bbox(self.test_vol_1_id))

        # Changing the geometry needs permission to edit the volume.
        other = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_annotate', other, project)
        assign_perm('can_browse', other, project)
        self.fake_authentication(username='test1')
        self.assertEqual(403, self.client.post(url, dict(box, update_geometry='true')).status_code)
        self.assertStatus(self.client.post(url, {'title': 'Renamed by test1'}))

    def test_volume_edit_comment_only(self):
        self.fake_authentication()
        # Change comment only
        response = self.client.post(
            f'/{self.test_project_id}/volumes/{self.test_vol_1_id}/', {'comment': 'New comment'}
        )
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, {
            'success': True,
            'volume_id': self.test_vol_1_id
        })
        cursor = connection.cursor()
        cursor.execute("""
            SELECT user_id, project_id, creation_time, editor_id, edition_time,
                name, comment, ST_Asx3D(geometry)
            FROM catmaid_volume
        """)
        rows = cursor.fetchall()
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row[0], self.test_user_id)
        self.assertEqual(row[1], self.test_project_id)
        self.assertTrue(abs(row[2] - self.test_vol_1_data['creation_time']) < datetime.timedelta(microseconds=1))
        self.assertEqual(row[3], self.test_user_id)
        # Edition time should be different, but needs to be set in a different
        # transaction.
        # self.assertTrue(abs(row[4] - self.test_vol_1_data['edition_time']) > datetime.timedelta(microseconds=1))
        self.assertEqual(row[5], self.test_vol_1_data['name'])
        self.assertEqual(row[6], 'New comment')
        self.assertEqual(row[7], self.test_vol_1_data['geometry'])

    def test_import_trimesh_from_stl(self):
        self.fake_authentication()
        assign_perm('can_import', self.test_user, self.test_project)
        with open(CUBE_PATH, 'rb') as f:
            response = self.client.post(
                f"/{self.test_project_id}/volumes/import",
                {"cube.stl": f}
            )

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(len(parsed_response), 1)
        self.assertTrue("cube.stl" in parsed_response)

        cube_id = parsed_response["cube.stl"]

        response = self.client.get(f"/{self.test_project_id}/volumes/{cube_id}/")

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response['name'], 'cube')
        self.assertEqual(parsed_response['bbox'], {
            'min': {'x': 0, 'y': 0, 'z': 0},
            'max': {'x': 1, 'y': 1, 'z': 1}
        })

    def test_export_stl(self):
        self.fake_authentication()
        assign_perm('can_import', self.test_user, self.test_project)
        with open(CUBE_PATH, 'rb') as f:
            response = self.client.post(
                f"/{self.test_project_id}/volumes/import",
                {"cube.stl": f}
            )

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(len(parsed_response), 1)
        self.assertTrue("cube.stl" in parsed_response)

        cube_id = parsed_response["cube.stl"]

        response = self.client.get(
            f"/{self.test_project_id}/volumes/{cube_id}/export.stl",
            HTTP_ACCEPT="model/x.stl-ascii,model/stl")

        self.assertStatus(response)

        # Errors about unsupported types are plain text
        response = self.client.get(
            f"/{self.test_project_id}/volumes/{cube_id}/export.stl",
            HTTP_ACCEPT="text/unknown")
        self.assertStatus(response, code=415)
        self.assertEqual(response['Content-Type'], 'text/plain')

    def test_import_malformed_data(self):
        self.fake_authentication()
        assign_perm('can_import', self.test_user, self.test_project)

        # Make sure a basic mesh can be added (a single triangle).
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Test volume",
                "mesh": json.dumps([
                    [[0,0,0], [1,0,0], [0,1,0]],
                    [[0,1,2]],
                ]),
            },
        )
        self.assertStatus(response, code=200)

        # No faces
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Malformed volume",
                "mesh": [
                    [[[0,0,0], [1,0,0], [0,1,0]]],
                ],
            },
        )
        self.assertStatus(response, code=400)
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Malformed volume",
                "mesh": [
                    [[[0,0,0], [1,0,0], [0,1,0]]],
                    [],
                ],
            },
        )
        self.assertStatus(response, code=400)

        # No points
        self.assertStatus(response, code=400)
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Test volume",
                "mesh": json.dumps([
                    [],
                    [[0,1,2]],
                ]),
            },
        )
        self.assertStatus(response, code=400)

        # To few points
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Test volume",
                "mesh": json.dumps([
                    [[1,0,0], [0,1,0]],
                    [[0,1,2]],
                ]),
            },
        )
        self.assertStatus(response, code=400)

        # Too many point dimensions
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add',
            {
                "type": "trimesh",
                "title": "Test volume",
                "mesh": json.dumps([
                    [[0,0,0,0], [1,0,0], [0,1,0]],
                    [[0,1,2]],
                ]),
            },
        )
        self.assertStatus(response, code=400)

        # Too many face dimensions
        response = self.client.post(
            f'/{self.test_project_id}/volumes/add', {
                "type": "trimesh",
                "title": "Test volume",
                "mesh": json.dumps([
                    [[0,0,0], [1,0,0], [0,1,0]],
                    [[0,1,2,0]],
                ]),
            },
        )
        self.assertStatus(response, code=400)
