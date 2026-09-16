# -*- coding: utf-8 -*-

import json

from guardian.shortcuts import assign_perm

from catmaid.fields import Double3D, Integer3D
from catmaid.models import (ClassInstance, ClassInstanceClassInstance,
        Project, ProjectStack, Stack, StackClassInstance, User)

from .common import CatmaidApiTestCase


class LabelSpacesApiTests(CatmaidApiTestCase):

    def setUp(self):
        super().setUp()
        self.stack = Stack.objects.create(title='Label test stack',
                dimension=Integer3D(20, 12, 3), resolution=Double3D(4, 4, 40))
        ProjectStack.objects.create(project_id=self.test_project_id,
                                    stack=self.stack)
        self.space_url = f'/{self.test_project_id}/stacks/{self.stack.id}/label-space'

    def parse(self, response):
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))

    def create_label(self, **params):
        return self.parse(self.client.post(f'{self.space_url}/labels', params))

    def test_label_space(self):
        self.fake_authentication()

        # No label space yet, and GET doesn't create one.
        self.assertEqual({'id': None, 'name': None, 'stack_id': self.stack.id,
                          'labels': []}, self.parse(self.client.get(self.space_url)))
        self.assertEqual({'id': None, 'name': None, 'stack_id': self.stack.id,
                          'labels': []}, self.parse(self.client.get(self.space_url)))

        # POST creates it, once.
        space = self.parse(self.client.post(self.space_url))
        self.assertIsNotNone(space['id'])
        self.assertEqual('Labels of Label test stack', space['name'])
        self.assertEqual([], space['labels'])
        self.assertEqual(space['id'], self.parse(self.client.post(self.space_url))['id'])
        link = StackClassInstance.objects.get(stack=self.stack)
        self.assertEqual('uses_labels_from', link.relation.relation_name)
        self.assertEqual('labelspace', link.class_instance.class_column.class_name)
        self.assertEqual(space['id'], link.class_instance_id)

        # New labels are class instances of the current user, without name by
        # default. Their ID is the label value.
        first = self.create_label()
        second = self.create_label(name='Mitochondrion')
        self.assertEqual('', first['name'])
        self.assertEqual('Mitochondrion', second['name'])
        self.assertEqual(self.test_user_id, first['user_id'])
        self.assertEqual(space['id'], first['label_space_id'])
        self.assertLess(first['id'], second['id'])
        label = ClassInstance.objects.get(pk=first['id'])
        self.assertEqual('volumelabel', label.class_column.class_name)
        self.assertTrue(ClassInstanceClassInstance.objects.filter(
                class_instance_a=label, class_instance_b_id=space['id'],
                relation__relation_name='member_of').exists())

        space = self.parse(self.client.get(self.space_url))
        self.assertEqual([first['id'], second['id']], [entry['id'] for entry in space['labels']])

        # Rename and delete
        label_url = f'/{self.test_project_id}/volume-labels/{first["id"]}'
        renamed = self.parse(self.client.post(label_url, {'name': 'Nucleus'}))
        self.assertEqual('Nucleus', renamed['name'])
        self.assertEqual(space['id'], renamed['label_space_id'])
        self.assertEqual('', self.parse(self.client.post(label_url, {'name': ''}))['name'])
        self.assertEqual(400, self.client.post(label_url, {}).status_code)
        deleted = self.parse(self.client.delete(label_url))
        self.assertEqual({'deleted': True, 'id': first['id'],
                          'label_space_id': space['id']}, deleted)
        self.assertEqual([second['id']], [entry['id'] for entry in
                         self.parse(self.client.get(self.space_url))['labels']])
        self.assertEqual(404, self.client.delete(label_url).status_code)

        # Only volume labels can be changed this way.
        response = self.client.post(f'/{self.test_project_id}/volume-labels/{space["id"]}',
                                    {'name': 'Other'})
        self.assertEqual(404, response.status_code)

        # Stacks of other projects have no label space here.
        other_stack = Stack.objects.create(title='Unlinked stack',
                dimension=Integer3D(2, 2, 2), resolution=Double3D(1, 1, 1))
        response = self.client.get(f'/{self.test_project_id}/stacks/{other_stack.id}/label-space')
        self.assertEqual(404, response.status_code)

    def test_new_label_creates_label_space(self):
        self.fake_authentication()
        label = self.create_label()
        space = self.parse(self.client.get(self.space_url))
        self.assertEqual(label['label_space_id'], space['id'])
        self.assertEqual([label['id']], [entry['id'] for entry in space['labels']])
        self.assertEqual(1, StackClassInstance.objects.filter(stack=self.stack).count())

    def test_max_value(self):
        self.fake_authentication()
        n_labels = ClassInstance.objects.filter(class_column__class_name='volumelabel').count()
        response = self.client.post(f'{self.space_url}/labels', {'max_value': 1})
        self.assertEqual(400, response.status_code)
        # Nothing was created
        self.assertEqual(n_labels, ClassInstance.objects.filter(
                class_column__class_name='volumelabel').count())
        self.create_label(max_value=2**32 - 1)

    def test_permissions(self):
        self.fake_authentication()
        label = self.create_label(name='Mine')
        label_url = f'/{self.test_project_id}/volume-labels/{label["id"]}'

        # Users who can only browse see labels, but can't create any.
        browser = User.objects.get(username='test1')
        project = Project.objects.get(pk=self.test_project_id)
        assign_perm('can_browse', browser, project)
        self.fake_authentication(username='test1')
        self.assertEqual(1, len(self.parse(self.client.get(self.space_url))['labels']))
        self.assertEqual(403, self.client.post(self.space_url).status_code)
        self.assertEqual(403, self.client.post(f'{self.space_url}/labels').status_code)

        # Other annotators use the same label space and get unique labels, but
        # can't change labels of others.
        assign_perm('can_annotate', browser, project)
        other_label = self.create_label()
        self.assertEqual(label['label_space_id'], other_label['label_space_id'])
        self.assertNotEqual(label['id'], other_label['id'])
        self.assertEqual(403, self.client.post(label_url, {'name': 'Theirs'}).status_code)
        self.assertEqual(403, self.client.delete(label_url).status_code)
        self.assertEqual('Mine', ClassInstance.objects.get(pk=label['id']).name)
