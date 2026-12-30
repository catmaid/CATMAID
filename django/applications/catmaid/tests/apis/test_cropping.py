# -*- coding: utf-8 -*-

import os
import tempfile

from unittest.mock import patch

from catmaid.control import cropping
from catmaid.control.common import id_generator

from .common import CatmaidApiTestCase


class CroppingApiTests(CatmaidApiTestCase):

    def setUp(self):
        super().setUp()
        tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(tmp_dir.cleanup)
        self.crop_dir = tmp_dir.name

        patcher = patch.object(cropping, 'crop_output_path', self.crop_dir)
        patcher.start()
        self.addCleanup(patcher.stop)

    def create_file(self, name, content=b'test data'):
        with open(os.path.join(self.crop_dir, name), 'wb') as f:
            f.write(content)

    def assertNotFound(self, name):
        response = self.client.get(f'/crop/download/{name}/')
        self.assertStatus(response)
        self.assertEqual(response['Content-Type'], 'text/plain')
        self.assertEqual(response.content.decode('utf-8'),
                f'Sorry, the requested file ({name}) was not found.')

    def test_download_generated_file(self):
        self.fake_authentication()
        # Use the same way to create file names as cropping jobs do
        name = f'{cropping.file_prefix}{id_generator()}.{cropping.file_extension}'
        self.create_file(name)

        response = self.client.get(f'/crop/download/{name}/')
        self.assertStatus(response)
        self.assertEqual(response['Content-Type'], 'image/' + cropping.file_extension)
        self.assertEqual(response['Content-Disposition'],
                f'attachment; filename="{name}"')
        self.assertEqual(response.content, b'test data')

    def test_download_missing_file(self):
        self.fake_authentication()
        self.assertNotFound(f'{cropping.file_prefix}abc123.{cropping.file_extension}')

    def test_download_other_file(self):
        """Files that aren't named like the result of a cropping job can't be
        downloaded, even if they exist in the output folder.
        """
        self.fake_authentication()
        prefix, extension = cropping.file_prefix, cropping.file_extension
        names = [
            'notes.txt',
            f'other.{extension}',
            f'{prefix}.{extension}',
            f'{prefix}abc123',
            f'{prefix}abc123.{extension}.txt',
            f'{prefix}abc-123.{extension}',
        ]
        for name in names:
            with self.subTest(name=name):
                self.create_file(name)
                self.assertNotFound(name)
