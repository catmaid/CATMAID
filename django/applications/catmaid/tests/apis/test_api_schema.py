# -*- coding: utf-8 -*-

import json

from drf_spectacular.validation import validate_schema

from .common import CatmaidApiTestCase


class ApiSchemaTests(CatmaidApiTestCase):

    def get_schema(self):
        response = self.client.get('/apis/schema/',
                HTTP_ACCEPT='application/vnd.oai.openapi+json')
        self.assertStatus(response)
        return json.loads(response.content.decode('utf-8'))

    def test_schema_is_valid(self):
        schema = self.get_schema()
        validate_schema(schema)
        self.assertEqual('CATMAID API', schema['info']['title'])

    def test_form_parameters(self):
        schema = self.get_schema()
        operations = schema['paths']['/{project_id}/annotations/']

        # Form parameters of POST requests are part of the request body
        post_body = operations['post']['requestBody']['content']
        self.assertIn('application/x-www-form-urlencoded', post_body)
        annotations = post_body['application/x-www-form-urlencoded']['schema']['properties']['annotations']
        self.assertEqual('array', annotations['type'])
        self.assertEqual('integer', annotations['items']['type'])

        # GET requests can't have a body, form parameters are query parameters
        get_operation = operations['get']
        self.assertNotIn('requestBody', get_operation)
        get_params = {p['name']: p for p in get_operation['parameters']}
        self.assertEqual('query', get_params['annotations']['in'])
        self.assertEqual('path', get_params['project_id']['in'])
        self.assertTrue(get_params['project_id']['required'])

    def test_file_parameters(self):
        schema = self.get_schema()
        body = schema['paths']['/{project_id}/volumes/import']['post']['requestBody']['content']
        self.assertEqual(['multipart/form-data'], list(body.keys()))
        file_param = body['multipart/form-data']['schema']['properties']['file']
        self.assertEqual({'type': 'string', 'format': 'binary'},
                {k: file_param[k] for k in ('type', 'format')})

    def test_description_without_spec(self):
        schema = self.get_schema()
        description = schema['paths']['/{project_id}/annotations/']['get']['description']
        self.assertTrue(description.startswith('List annotations matching filtering criteria'))
        self.assertNotIn('---', description)
        self.assertNotIn('paramType', description)

    def test_swagger_ui(self):
        response = self.client.get('/apis/')
        self.assertStatus(response, code=200)
        self.assertIn('swagger-ui', response.content.decode('utf-8'))
