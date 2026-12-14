# -*- coding: utf-8 -*-

# API endpoints are documented in their doc strings: the text before a line
# containing only "---" is the description, the YAML below it specifies the
# parameters (Swagger 1.2 style, like django-rest-swagger used to read it).
# This schema class converts this into an OpenAPI 3 schema using
# drf-spectacular.

import inspect
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

import yaml

from drf_spectacular.openapi import AutoSchema
from drf_spectacular.plumbing import whitelisted
from drf_spectacular.settings import spectacular_settings
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter
from rest_framework import renderers
from rest_framework.generics import GenericAPIView

logger = logging.getLogger(__name__)

# A line containing only "---" separates description and API specification.
SPEC_SEPARATOR = re.compile(r'^[ \t]*---[ \t]*$', re.MULTILINE)

# Methods that can't have a request body. Form parameters are passed as query
# parameters with these methods.
QUERY_METHODS = ('GET', 'HEAD', 'DELETE', 'OPTIONS')

# Operation ID suffixes by HTTP method, like drf-spectacular uses them.
OPERATION_ACTIONS = {
    'GET': 'retrieve',
    'POST': 'create',
    'PUT': 'update',
    'PATCH': 'partial_update',
    'DELETE': 'destroy',
}

# Map Swagger 1.2 type names and common aliases to OpenAPI types.
TYPE_MAP = {
    'integer': 'integer',
    'int': 'integer',
    'number': 'number',
    'float': 'number',
    'double': 'number',
    'boolean': 'boolean',
    'bool': 'boolean',
    'string': 'string',
    'array': 'array',
    'object': 'object',
    'file': 'file',
}


def split_doc(doc: Optional[str]) -> Tuple[str, Optional[Dict[str, Any]]]:
    """Split a doc string into its description and its parsed YAML API
    specification (or None if there is none or it can't be parsed).
    """
    if not doc:
        return '', None
    components = SPEC_SEPARATOR.split(doc, maxsplit=1)
    description = components[0]
    spec = None
    if len(components) > 1:
        try:
            spec = yaml.load(inspect.cleandoc(components[1]), Loader=yaml.FullLoader)
        except Exception as e:
            logger.warning(f"Can't parse YAML doc string: {e}")
        if not isinstance(spec, dict):
            spec = None
    return description, spec


def get_spec_parameters(spec: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Return the parameter list of an API spec. Parameters can be specified as
    list or as dictionary, keyed by name.
    """
    params = spec.get('parameters') or []
    if isinstance(params, dict):
        param_list = []
        for param_name, param in params.items():
            param = dict(param or {})
            param.setdefault('name', param_name)
            param_list.append(param)
        params = param_list
    elif not isinstance(params, list):
        raise ValueError(f"Unknown parameter type ({type(params)}) in API spec")
    return [p for p in params if isinstance(p, dict) and p.get('name')]


def coerce_value(value: Any, value_type: str) -> Any:
    """Doc strings often specify default values as strings, e.g. "false". Convert
    them to the parameter type if possible.
    """
    if not isinstance(value, str):
        return value
    try:
        if value_type == 'boolean' and value.strip().lower() in ('true', 'false'):
            return value.strip().lower() == 'true'
        if value_type == 'integer':
            return int(value)
        if value_type == 'number':
            return float(value)
    except ValueError:
        pass
    return value


def to_openapi_schema(param: Dict[str, Any]) -> Dict[str, Any]:
    """Convert the type information of a Swagger 1.2 parameter (or items
    definition) into an OpenAPI schema object.
    """
    raw_type = str(param.get('type') or param.get('dataType') or 'string')
    param_type = TYPE_MAP.get(raw_type.strip().lower(), 'string')

    schema: Dict[str, Any]
    if param_type == 'file':
        schema = {'type': 'string', 'format': 'binary'}
    elif param_type == 'array':
        items = param.get('items')
        items_schema = to_openapi_schema(items) if isinstance(items, dict) else {'type': 'string'}
        schema = {'type': 'array', 'items': items_schema}
    else:
        schema = {'type': param_type}
        if param.get('format'):
            schema['format'] = str(param['format'])

    if param.get('enum'):
        schema['enum'] = list(param['enum'])
    default = param.get('defaultValue', param.get('default'))
    if default is not None:
        schema['default'] = coerce_value(default, schema['type'])
    if param.get('allowMultiple') and schema['type'] != 'array':
        schema = {'type': 'array', 'items': schema}
    return schema


class CustomSchema(AutoSchema):
    """Read descriptions and parameters from the YAML in endpoint doc strings.
    """

    def _get_doc(self) -> Optional[str]:
        # Method specific doc strings take precedence over the view's doc string.
        view = self.view
        method_name = getattr(view, 'action', None) or self.method.lower()
        method = getattr(view, method_name, None)
        doc = getattr(method, '__doc__', None)
        if not doc:
            doc = view.__doc__
        return doc

    def _get_spec(self) -> Optional[Dict[str, Any]]:
        return split_doc(self._get_doc())[1]

    def _get_spec_parameters(self) -> Optional[List[Dict[str, Any]]]:
        spec = self._get_spec()
        if spec is None:
            return None
        try:
            return get_spec_parameters(spec)
        except ValueError as e:
            logger.warning(f"{e} for path {self.path}")
            return None

    def map_renderers(self, attribute: str) -> List[Any]:
        # Like drf-spectacular's implementation, but renderers without the
        # attribute are ignored (e.g. volume.AnyRenderer has no format).
        def use_renderer(r):
            if spectacular_settings.RENDERER_WHITELIST is not None:
                return whitelisted(r, spectacular_settings.RENDERER_WHITELIST)
            return not isinstance(r, renderers.BrowsableAPIRenderer)

        return list(dict.fromkeys([
            getattr(r, attribute).split(';')[0]
            for r in self.view.get_renderers()
            if use_renderer(r) and getattr(r, attribute, None)
        ]))

    def _has_serializer(self) -> bool:
        view = self.view
        return isinstance(view, GenericAPIView) or \
                callable(getattr(view, 'get_serializer', None)) or \
                getattr(view, 'serializer_class', None) is not None

    def _is_body_parameter(self, param: Dict[str, Any]) -> bool:
        return self.method not in QUERY_METHODS and \
                param.get('paramType', 'form') in ('form', 'body')

    def get_operation_id(self) -> str:
        # Unlike drf-spectacular's default, path variables are part of the
        # operation ID, because many views are available through more than one
        # path (e.g. with and without object ID). The project ID is left out,
        # because most paths start with it.
        tokens = []
        for token in self.path.strip('/').split('/'):
            if token and token != '{project_id}':
                tokens.append(re.sub(r'\W+', '_', token).strip('_'))
        if not tokens:
            tokens.append('project' if '{project_id}' in self.path else 'root')
        tokens.append(OPERATION_ACTIONS.get(self.method, self.method.lower()))
        return '_'.join(tokens)

    def get_description(self) -> str:
        description, _ = split_doc(self._get_doc())
        # Remove any leading or trailing whitespace, otherwise everything becomes
        # a block quote (due to Python comments being indented).
        return '\n'.join(line.strip() for line in description.splitlines()).strip()

    def get_override_parameters(self) -> List[Any]:
        params = self._get_spec_parameters()
        if params is None:
            return super().get_override_parameters()

        override_params = []
        for param in params:
            if self._is_body_parameter(param):
                continue
            location = param.get('paramType', 'form')
            if location == 'path':
                location = OpenApiParameter.PATH
            elif location == 'header':
                location = OpenApiParameter.HEADER
            else:
                location = OpenApiParameter.QUERY
            override_params.append(OpenApiParameter(
                name=param['name'],
                type=to_openapi_schema(param),
                location=location,
                # Path parameters are always required
                required=location == OpenApiParameter.PATH or bool(param.get('required')),
                description=param.get('description')))
        return override_params

    def get_response_serializers(self) -> Any:
        # Responses aren't documented yet for views without serializer.
        if not self._has_serializer():
            return OpenApiTypes.ANY
        return super().get_response_serializers()

    def get_request_serializer(self) -> Any:
        params = self._get_spec_parameters()
        if params is None:
            if not self._has_serializer():
                return {}
            return super().get_request_serializer()

        properties = {}
        required = []
        for param in params:
            if not self._is_body_parameter(param):
                continue
            schema = to_openapi_schema(param)
            if param.get('description'):
                schema['description'] = param['description']
            properties[param['name']] = schema
            if param.get('required'):
                required.append(param['name'])

        # Without body parameters, there is no request body.
        if not properties:
            return {}

        body_schema: Dict[str, Any] = {'type': 'object', 'properties': properties}
        if required:
            body_schema['required'] = required

        # Most endpoints read request.POST, which isn't populated for JSON
        # requests. Therefore only form encodings are documented.
        has_files = any(s.get('format') == 'binary' for s in properties.values())
        if has_files:
            media_types = ['multipart/form-data']
        else:
            media_types = ['application/x-www-form-urlencoded', 'multipart/form-data']
        return {media_type: body_schema for media_type in media_types}
