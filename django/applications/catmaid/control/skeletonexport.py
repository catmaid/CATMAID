# -*- coding: utf-8 -*-

import array
from collections import defaultdict, deque
from datetime import datetime, timezone
from functools import partial
import json
import logging
from math import sqrt
import msgpack
import networkx as nx
from psycopg.types.range import Range
import struct
from typing import Any, DefaultDict, Dict, List, Optional, Set, Tuple, Union

from django.db import connection
from django.http import HttpRequest, HttpResponse, JsonResponse, Http404
from django.db.models.query import QuerySet

from rest_framework.decorators import api_view

from catmaid.models import UserRole, ClassInstance, Treenode, \
        TreenodeClassInstance, ConnectorClassInstance, Review, User
from catmaid.control import export_NeuroML_Level3
from catmaid.control.authentication import requires_user_role
from catmaid.control.link import KNOWN_LINK_PAIRS, LINK_RELATION_NAMES
from catmaid.control.common import (get_relation_to_id_map, get_request_bool,
        get_request_list, is_empty)
from catmaid.control.review import get_treenodes_to_reviews, \
        get_treenodes_to_reviews_with_time
from catmaid.control.tree_util import edge_count_to_root, partition


try:
    from exportneuroml import neuroml_single_cell, neuroml_network
except ImportError:
    logging.getLogger(__name__).warning("NeuroML module could not be loaded.")


def default(obj:Union[Range, datetime]) -> str:
    """Default JSON serializer."""

    if isinstance(obj, Range):
        l_bound = "[" if obj.lower_inc else "("
        u_bound = "]" if obj.upper_inc else ")"
        return f"{l_bound}{obj.lower},{obj.upper}{u_bound}"
    elif isinstance(obj, datetime):
        return str(obj)

    raise TypeError('Not sure how to serialize object of type %s: %s' % (type(obj), obj,))


def get_treenodes_qs(project_id=None, skeleton_id=None, with_labels:bool=True) -> Tuple[QuerySet, QuerySet, QuerySet]:
    treenode_qs = Treenode.objects.filter(skeleton_id=skeleton_id)
    if with_labels:
        labels_qs = TreenodeClassInstance.objects.filter(
            relation__relation_name='labeled_as',
            treenode__skeleton_id=skeleton_id).select_related('treenode', 'class_instance')
        labelconnector_qs = ConnectorClassInstance.objects.filter(
            relation__relation_name='labeled_as',
            connector__treenodeconnector__treenode__skeleton_id=skeleton_id).select_related('connector', 'class_instance')
    else:
        labels_qs = []
        labelconnector_qs = []
    return treenode_qs, labels_qs, labelconnector_qs


def get_swc_string(project_id, skeleton_id, treenodes_qs:QuerySet, linearize_ids:bool=False,
        soma_markers:Optional[List[str]]=None, get_extra_cols=None) -> str:
    """
    Structure identifiers (www.neuromorpho.org):
    0 - undefined
    1 - soma
    2 - axon
    3 - (basal) dendrite
    4 - apical dendrite
    5+ - custom
    """
    # If there are soma tags asked for for soma marking, get them for the whole
    # query set.
    soma_node_id = None
    if soma_markers:
        radius_markers = list(filter(lambda x: x.startswith('radius:'),
                soma_markers))
        cursor = connection.cursor()
        if 'tag:soma' in soma_markers:
            # Get nodes tagges with soma
            cursor.execute("""
                SELECT DISTINCT t.id
                FROM treenode_class_instance tci
                JOIN class_instance ci
                    ON ci.id = tci.class_instance_id
                JOIN class c
                    ON c.id = ci.class_id
                JOIN relation r
                    ON r.id = tci.relation_id
                JOIN treenode t
                    ON t.id = tci.treenode_id
                WHERE c.project_id = %(project_id)s
                    AND t.project_id = %(project_id)s
                    AND t.skeleton_id = %(skeleton_id)s
                    AND c.class_name = 'label'
                    AND ci.name = 'soma'
                    AND r.relation_name = 'labeled_as'
            """, {
                'project_id': project_id,
                'skeleton_id': skeleton_id,
            })

            soma_nodes = cursor.fetchall()
            if len(soma_nodes) > 1:
                raise ValueError(f'More than one node found that is tagged "soma" in skeleton {skeleton_id}')
            elif len(soma_nodes) == 1:
                soma_node_id = soma_nodes[0][0]
        elif radius_markers:
            radius_marker_parts = radius_markers[0].split(':')
            if len(radius_marker_parts) != 2:
                raise ValueError("Unexpected radius marker format: " +
                        radius_markers[0])
            radius = float(radius_marker_parts[1])

            cursor.execute("""
                SELECT id
                FROM treenode t
                WHERE t.project_id = %(project_id)s
                    AND t.skeleton_id = %(skeleton_id)s
                    AND t.radius >= %(radius)s
            """, {
                'project_id': project_id,
                'skeleton_id': skeleton_id,
                'radius': radius,
            })

            soma_nodes = cursor.fetchall()
            if len(soma_nodes) > 1:
                raise ValueError(f"More than one node found with radius >= {radius}nm in skeleton {skeleton_id}")
            elif len(soma_nodes) == 1:
                soma_node_id = soma_nodes[0][0]

    all_rows = []
    for tn in treenodes_qs:
        struct_identifier = 0
        if soma_markers:
            found = False
            if soma_node_id:
                if tn.id == soma_node_id:
                    struct_identifier = 1
                    found = True
            elif 'root' in soma_markers:
                if tn.parent_id is None:
                    struct_identifier = 1
                    found = True

        swc_row = [tn.id]
        swc_row.append(struct_identifier)
        swc_row.append(tn.location_x)
        swc_row.append(tn.location_y)
        swc_row.append(tn.location_z)
        swc_row.append(max(tn.radius, 0))
        swc_row.append(-1 if tn.parent_id is None else tn.parent_id)

        if get_extra_cols:
            swc_row.extend(get_extra_cols(tn))

        all_rows.append(swc_row)

    if linearize_ids:
        # Find successors for each node
        successors:DefaultDict[Any, List] = defaultdict(list)
        root = None
        for tn in all_rows:
            node, parent = tn[0], tn[6]
            if parent == -1:
                root = node
            else:
                successors[parent].append(node)
        # Map each node to a new incremental ID
        id_map = dict()
        working_set = deque([root])
        count = 1
        while working_set:
            node = working_set.popleft()
            id_map[node] = count
            count += 1
            working_set.extend(successors[node])
        # Replace each original ID with the mapped ID
        for tn in all_rows:
            tn[0] = id_map[tn[0]]
            tn[6] = id_map[tn[6]] if tn[6] != -1 else -1
        # Sort based on node ID
        all_rows.sort(key=lambda tn: tn[0])

    result = ""
    for row in all_rows:
        result += " ".join(map(str, row)) + "\n"
    return result

def export_skeleton_response(request:HttpRequest, project_id=None, skeleton_id=None, format:Optional[str]=None) -> Union[HttpResponse, JsonResponse]:
    treenode_qs, labels_qs, labelconnector_qs = get_treenodes_qs(project_id, skeleton_id)

    # Make sure we export in consistent order
    treenode_qs = treenode_qs.order_by('id')

    if format == 'swc':
        linearize_ids = get_request_bool(request.GET, 'linearize_ids', False)
        soma_markers = get_request_list(request.GET, 'soma_markers', [])
        return HttpResponse(get_swc_string(project_id, skeleton_id, treenode_qs,
                linearize_ids, soma_markers), content_type='text/plain')
    if format == 'eswc':
        linearize_ids = get_request_bool(request.GET, 'linearize_ids', False)
        soma_markers = get_request_list(request.GET, 'soma_markers', [])
        user_map = dict(User.objects.all().values_list('id', 'username'))

        def get_extra_cols(treenode):
            return [
                str(user_map[treenode.user_id]),
                str(treenode.creation_time.isoformat()),
                str(user_map[treenode.editor_id]),
                str(treenode.edition_time.isoformat()),
                str(treenode.confidence),
            ]

        return HttpResponse(get_swc_string(project_id, skeleton_id, treenode_qs,
                linearize_ids, soma_markers, get_extra_cols=get_extra_cols),
                content_type='text/plain')
    elif format == 'json':
        return JsonResponse(treenode_qs)
    else:
        raise Exception("Unknown format ('%s') in export_skeleton_response" % (format,))


@api_view(['GET'])
@requires_user_role(UserRole.Browse)
def compact_skeleton_detail(request:HttpRequest, project_id=None, skeleton_id=None) -> Union[HttpResponse, JsonResponse]:
    """Get a compact treenode representation of a skeleton, optionally with the
    history of individual nodes and connectors.

    Returns, in JSON, [[nodes], [connectors], {nodeID: [tags]}], with
    connectors and tags being empty when 0 == with_connectors and 0 ==
    with_tags, respectively.

    Each element in the [nodes] array has the following form:

    [id, parent_id, user_id, location_x, location_y, location_z, radius, confidence].

    Each element in the [connectors] array has the following form, with the
    third element representing the connector link as 0 = presynaptic, 1 =
    postsynaptic, 2 = gap junction, 3 = mitochondria, -1 = other:

    [treenode_id, connector_id, 0|1|2|-1, location_x, location_y, location_z]

    Optionally, the user ID, the link confidence and the partner counts are
    appended to each connector row, in this order. Partner counts are a list
    of five numbers: the number of other links to the same connector with the
    partner relation of a link's relation (see KNOWN_LINK_PAIRS), for each link
    confidence 1-5. Link confidence and partner counts aren't available with
    history data.

    If history data is requested, each row contains a validity interval. Note
    that for the live table entry (the currently valid version), there are
    special semantics for this interval: The upper bound is older than or the
    same as the lower bound. This is done to encode the information of this row
    being the most recent version and including the original creation time at
    the same time, plus it requires less queries on the back-end to retireve
    data. This requires the client to do slightly more work, but unfortunately
    the original creation time is needed for data that was created without
    history tables enabled.
    ---
    parameters:
    - name: with_connectors
      description: |
        Whether linked connectors should be returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_tags
      description: |
        Whether tags should be returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_history
      description: |
        Whether history information should be returned for each treenode and
        connector.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_merge_history
      description: |
        Whether the history of arbors merged into the requested skeleton should
        be returned. Only used if history is returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_reviews
      description: |
        Whether a node index should be returned that maps node IDs to the
        list of reviews done on them, respects history parameter.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_annotations
      description: |
        Whether the list of linked annotations should be returned. If history
        should be returned, returns all link versions.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_user_info
      description: |
        Whether all result elements should contain also the creator ID.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: ordered
      description: |
        Whether result skeletons should be ordered by ID.
      required: false
      type: boolean
      defaultValue: true
      paramType: form
    - name: with_edition_times
      description: |
        Whether all result elements should contain also the latest edition time.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_relation_ids
      description: |
        Whether connector links should reference their relation ID instead
        of the 0|1|2|3|4|-1 index. If enabled, links of all known link types
        are returned, not only the indexed ones.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_link_confidence
      description: |
        Whether the confidence of each connector link should be appended to
        its row. Not available with history data.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_partner_counts
      description: |
        Whether partner counts should be appended to each connector row: the
        number of other links to the same connector with the partner relation
        of the link's relation, for each confidence 1-5. Not available with
        history data.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    type:
    - type: array
      items:
        type: string
      required: true
    """
    # Sanitize
    project_id = int(project_id)
    skeleton_id = int(skeleton_id)
    with_connectors = get_request_bool(request.GET, "with_connectors", False)
    with_tags = get_request_bool(request.GET, "with_tags", False)
    with_history = get_request_bool(request.GET, "with_history", False)
    with_merge_history = get_request_bool(request.GET, "with_merge_history", False)
    with_reviews = get_request_bool(request.GET, "with_reviews", False)
    with_annotations = get_request_bool(request.GET, "with_annotations", False)
    with_user_info = get_request_bool(request.GET, "with_user_info", False)
    with_edition_times = get_request_bool(request.GET, "with_edition_times", False)
    with_relation_ids = get_request_bool(request.GET, "with_relation_ids", False)
    with_link_confidence = get_request_bool(request.GET, "with_link_confidence", False)
    with_partner_counts = get_request_bool(request.GET, "with_partner_counts", False)
    return_format = request.GET.get('format', 'json')
    ordered = get_request_bool(request.GET, "ordered", False)

    result = _compact_skeleton(project_id, skeleton_id, with_connectors,
                               with_tags, with_history, with_merge_history,
                               with_reviews, with_annotations, with_user_info,
                               ordered, with_edition_times=with_edition_times,
                               with_relation_ids=with_relation_ids,
                               with_link_confidence=with_link_confidence,
                               with_partner_counts=with_partner_counts)

    if return_format == 'msgpack':
        data = msgpack.packb(result)
        return HttpResponse(data, content_type='application/octet-stream')
    else:
        return JsonResponse(result, safe=False,
                json_dumps_params={
                    'separators': (',', ':'),
                    'default': default
                })

@requires_user_role(UserRole.Browse)
def compact_skeleton(request:HttpRequest, project_id=None, skeleton_id=None,
        with_connectors=None, with_tags=None) -> JsonResponse:
    """Get a compact treenode representation of a skeleton, optionally with the
    history of individual nodes and connectors. This does exactly the same as
    compact_skeleton_detail(), but provides a slightly different interface. This
    is done to provide backward compatibility, because many external tools still
    use this endpoint.
    """
    # Sanitize
    project_id = int(project_id)
    skeleton_id = int(skeleton_id)
    with_connectors = int(with_connectors) != 0
    with_tags = int(with_tags) != 0
    with_history = get_request_bool(request.GET, "with_history", False)
    # Indicate if history of merged in skeletons should also be included if
    # history is returned. Ignored if history is not retrieved.
    with_merge_history = get_request_bool(request.GET, "with_merge_history", False)
    with_reviews = get_request_bool(request.GET, "with_reviews", False)
    with_annotations = get_request_bool(request.GET, "with_annotations", False)
    with_user_info = get_request_bool(request.GET, "with_user_info", False)
    with_edition_times = get_request_bool(request.GET, "with_edition_times", False)
    ordered = get_request_bool(request.GET, "ordered", False)

    result = _compact_skeleton(project_id, skeleton_id, with_connectors,
                               with_tags, with_history, with_merge_history,
                               with_reviews, with_annotations, with_user_info,
                               ordered, with_edition_times=with_edition_times)

    return JsonResponse(result, safe=False,
            json_dumps_params={
                'separators': (',', ':'),
                'default': default
            })


@api_view(['POST'])
@requires_user_role(UserRole.Browse)
def compact_skeleton_detail_many(request:HttpRequest, project_id=None) -> Union[HttpResponse, JsonResponse]:
    """Get a compact treenode representation of a list of skeletons

    The returned data can optionally with the history of individual nodes and
    connectors.

    Returns, in JSON, [[nodes], [connectors], {nodeID: [tags]}], with
    connectors and tags being empty when 0 == with_connectors and 0 ==
    with_tags, respectively.

    Each element in the [nodes] array has the following form:

    [skeleton_id, id, parent_id, user_id, location_x, location_y, location_z, radius, confidence].

    Each element in the [connectors] array has the following form, with the
    third element representing the connector link as 0 = presynaptic, 1 =
    postsynaptic, 2 = gap junction, 3 = desmosome, 4 = mitochondria, -1 = other:

    [treenode_id, connector_id, 0|1|2|-1, location_x, location_y, location_z]

    Optionally, the user ID, the link confidence and the partner counts are
    appended to each connector row, in this order. Partner counts are a list
    of five numbers: the number of other links to the same connector with the
    partner relation of a link's relation (see KNOWN_LINK_PAIRS), for each link
    confidence 1-5. Link confidence and partner counts aren't available with
    history data.

    If history data is requested, each row contains a validity interval. Note
    that for the live table entry (the currently valid version), there are
    special semantics for this interval: The upper bound is older than or the
    same as the lower bound. This is done to encode the information of this row
    being the most recent version and including the original creation time at
    the same time, plus it requires less queries on the back-end to retireve
    data. This requires the client to do slightly more work, but unfortunately
    the original creation time is needed for data that was created without
    history tables enabled.
    ---
    parameters:
    - name: skeleton_ids
      description: List of skeletons
      type: array
      items:
        type: integer
      required: true
    - name: with_connectors
      description: |
        Whether linked connectors should be returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_tags
      description: |
        Whether tags should be returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_history
      description: |
        Whether history information should be returned for each treenode and connector.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_merge_history
      description: |
        Whether the history of arbors merged into the requested skeleton should be returned. Only used if history is returned.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_reviews
      description: |
        Whether a node index should be returned that maps node IDs to the
        list of reviews done on them, respects history parameter.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_annotations
      description: |
        Whether the list of linked annotations should be returned. If history
        should be returned, returns all link versions.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_user_info
      description: |
        Whether all result elements should contain also the creator ID.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_edition_times
      description: |
        Whether all result elements should contain also the latest edition time.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_relation_ids
      description: |
        Whether connector links should reference their relation ID instead
        of the 0|1|2|3|4|-1 index. If enabled, links of all known link types
        are returned, not only the indexed ones.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_link_confidence
      description: |
        Whether the confidence of each connector link should be appended to
        its row. Not available with history data.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_partner_counts
      description: |
        Whether partner counts should be appended to each connector row: the
        number of other links to the same connector with the partner relation
        of the link's relation, for each confidence 1-5. Not available with
        history data.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: with_linked_nodes_only
      description: |
        Whether only the root node, the nodes linked to a returned connector
        link and the passed in split nodes should be returned for each
        skeleton, instead of all nodes. Row formats don't change. Not
        available with history data, tags, reviews or annotations.
      required: false
      type: boolean
      defaultValue: "false"
      paramType: form
    - name: split_node_ids
      description: |
        Treenodes that should be returned in addition to the root and linked
        nodes, if they belong to a requested skeleton. For each skeleton that
        contains one of them, the result's reduced_parents field maps the ID
        of each of the skeleton's returned nodes to the ID of its nearest
        returned ancestor, as a list of [node_id, parent_id] rows. The
        parent_id of the root is null. Only available with
        with_linked_nodes_only.
      required: false
      type: array
      items:
        type: integer
      paramType: form
    type:
    - type: array
      items:
        type: string
      required: true
    """
    # Sanitize
    skeleton_ids = get_request_list(request.POST, "skeleton_ids", map_fn=int)
    with_connectors = get_request_bool(request.POST, "with_connectors", False)
    with_tags = get_request_bool(request.POST, "with_tags", False)
    with_history = get_request_bool(request.POST, "with_history", False)
    with_merge_history = get_request_bool(request.POST, "with_merge_history", False)
    with_reviews = get_request_bool(request.POST, "with_reviews", False)
    with_annotations = get_request_bool(request.POST, "with_annotations", False)
    with_user_info = get_request_bool(request.POST, "with_user_info", False)
    with_edition_times = get_request_bool(request.POST, "with_edition_times", False)
    with_relation_ids = get_request_bool(request.POST, "with_relation_ids", False)
    with_link_confidence = get_request_bool(request.POST, "with_link_confidence", False)
    with_partner_counts = get_request_bool(request.POST, "with_partner_counts", False)
    with_linked_nodes_only = get_request_bool(request.POST, "with_linked_nodes_only", False)
    split_node_ids = get_request_list(request.POST, "split_node_ids", None, map_fn=int)
    return_format = request.POST.get('format', 'json')
    ordered = get_request_bool(request.POST, "ordered", False)

    if not skeleton_ids:
        raise ValueError("No skeleton IDs provided")

    if split_node_ids is not None and not with_linked_nodes_only:
        raise ValueError("Split nodes are only available with linked nodes only")

    reduced_parents = None
    if with_linked_nodes_only:
        if with_history or with_merge_history or with_tags or with_reviews or with_annotations:
            raise ValueError("Linked nodes only aren't available with history "
                    "data, tags, reviews or annotations")
        skeletons, reduced_parents = _compact_skeletons_linked_nodes(project_id,
                skeleton_ids, with_connectors, with_user_info, ordered,
                with_edition_times=with_edition_times,
                with_relation_ids=with_relation_ids,
                with_link_confidence=with_link_confidence,
                with_partner_counts=with_partner_counts,
                split_node_ids=split_node_ids)
    else:
        skeletons = {}
        for skeleton_id in skeleton_ids:
            skeletons[skeleton_id] = _compact_skeleton(project_id, skeleton_id,
                    with_connectors, with_tags, with_history, with_merge_history,
                    with_reviews, with_annotations, with_user_info, ordered,
                    with_edition_times=with_edition_times,
                    with_relation_ids=with_relation_ids,
                    with_link_confidence=with_link_confidence,
                    with_partner_counts=with_partner_counts)

    result:Dict[str, Any] = {
        "skeletons": skeletons
    }
    if split_node_ids is not None:
        result["reduced_parents"] = reduced_parents

    if return_format == 'msgpack':
        data = msgpack.packb(result)
        return HttpResponse(data, content_type='application/octet-stream')
    else:
        return JsonResponse(result, safe=False, json_dumps_params={
            'separators': (',', ':'),
            'default': default
        })


def _get_link_relations(relations, with_relation_ids) -> Tuple[List[int], Any]:
    """Get the IDs of the relations of connector links to return and a
    function that maps a relation ID to its value in result rows: the relation
    ID itself or, without with_relation_ids, the 0|1|2|3|4|-1 index.
    """
    pre = relations['presynaptic_to']
    post = relations['postsynaptic_to']
    gj = relations.get('gapjunction_with', -1)
    dm = relations.get('desmosome_with', -3)
    mc = relations.get('mitochondrion_of', -4)
    relation_index = {pre: 0, post: 1, gj: 2, dm: 3, mc: 4}
    if with_relation_ids:
        # Return links of all known link types with their relation ID
        relation_ids = [relations[r] for r in LINK_RELATION_NAMES if r in relations]
    else:
        relation_ids = [pre, post, gj, dm, mc]

    def map_relation(relation_id):
        if with_relation_ids:
            return relation_id
        return relation_index.get(relation_id, -1)

    return relation_ids, map_relation


def _get_partner_relations(relations) -> Dict[int, int]:
    """Map the ID of each link relation of KNOWN_LINK_PAIRS to the ID of its
    partner relation.
    """
    partner_relations = {}
    for link_pair in KNOWN_LINK_PAIRS.values():
        source = relations.get(link_pair['source'])
        target = relations.get(link_pair['target'])
        if source is not None and target is not None:
            partner_relations[source] = target
            partner_relations[target] = source
    return partner_relations


def _get_reduced_parents(parents:Dict[int, Optional[int]], kept_ids:Set[int]) -> List[List]:
    """Get the nearest ancestor of each kept node that is kept as well, using a
    dictionary of node ID vs parent ID. Returns a list of [node_id, parent_id]
    rows, the parent ID of a node without kept ancestors is None.
    """
    # The nearest kept ancestor of each visited node that isn't kept, so that
    # each path is walked only once.
    nearest:Dict[int, Optional[int]] = {}
    rows = []
    for node_id in kept_ids:
        path = []
        current = parents.get(node_id)
        while current is not None and current not in kept_ids:
            if current in nearest:
                current = nearest[current]
                break
            path.append(current)
            current = parents.get(current)
        for path_node_id in path:
            nearest[path_node_id] = current
        rows.append([node_id, current])
    return rows


def _compact_skeletons_linked_nodes(project_id, skeleton_ids, with_connectors=True,
        with_user_info=False, ordered=False, with_edition_times=False,
        with_relation_ids=False, with_link_confidence=False,
        with_partner_counts=False, split_node_ids=None) -> Tuple[Dict[int, Tuple], Dict[int, List]]:
    """Get a reduced compact representation of many skeletons at once, in the
    format of _compact_skeleton(): only the root node, the nodes linked to a
    returned connector link and the passed in split nodes are included. Tags,
    reviews, annotations and history aren't available. Returns a dictionary of
    skeleton ID vs (nodes, connectors, tags, reviews, annotations) and a
    dictionary of skeleton ID vs reduced parent rows (see
    _get_reduced_parents()) for the skeletons that contain split nodes.
    """
    cursor = connection.cursor()
    cursor.execute("""
        SELECT relation_name, id FROM relation WHERE project_id=%(project_id)s
    """, {
        'project_id': project_id,
    })
    relations = dict(cursor.fetchall())
    relation_ids, map_relation = _get_link_relations(relations, with_relation_ids)

    nodes:DefaultDict[int, List] = defaultdict(list)
    connectors:DefaultDict[int, List] = defaultdict(list)
    link_rows:List[Tuple] = []

    if with_connectors:
        cursor.execute('''
            SELECT tc.skeleton_id, tc.treenode_id, tc.connector_id, tc.relation_id,
                c.location_x, c.location_y, c.location_z, tc.user_id, tc.confidence
            FROM treenode_connector tc
            JOIN connector c
                ON tc.connector_id = c.id
            WHERE tc.skeleton_id = ANY(%(skeleton_ids)s::bigint[])
            AND tc.relation_id = ANY(%(relation_ids)s::bigint[])
        ''', {
            'skeleton_ids': skeleton_ids,
            'relation_ids': relation_ids,
        })
        link_rows = cursor.fetchall()

    # Count the links of all involved connectors by relation and confidence,
    # to get for each link the other links to the same connector that have
    # the partner relation of the link's relation.
    partner_counts:Dict[Tuple[int, int], List[int]] = {}
    partner_relations = _get_partner_relations(relations) if with_partner_counts else {}
    if with_partner_counts and link_rows:
        cursor.execute('''
            SELECT p.connector_id, p.relation_id, p.confidence, count(*)
            FROM treenode_connector p
            WHERE p.connector_id = ANY(%(connector_ids)s::bigint[])
            AND p.relation_id = ANY(%(partner_relation_ids)s::bigint[])
            GROUP BY 1, 2, 3
        ''', {
            'connector_ids': list(set(row[2] for row in link_rows)),
            'partner_relation_ids': list(set(partner_relations.values())),
        })
        for connector_id, relation_id, confidence, count in cursor.fetchall():
            counts = partner_counts.get((connector_id, relation_id))
            if counts is None:
                counts = partner_counts[(connector_id, relation_id)] = [0] * 5
            counts[confidence - 1] = count

    for skeleton_id, treenode_id, connector_id, relation_id, x, y, z, user_id, \
            confidence in link_rows:
        row:List[Any] = [treenode_id, connector_id, map_relation(relation_id), x, y, z]
        if with_user_info:
            row.append(user_id)
        if with_link_confidence:
            row.append(confidence)
        if with_partner_counts:
            partner_relation = partner_relations.get(relation_id)
            counts = [0] * 5
            if partner_relation is not None:
                counts = list(partner_counts.get((connector_id, partner_relation), counts))
                # A link isn't its own partner
                if partner_relation == relation_id:
                    counts[confidence - 1] -= 1
            row.append(counts)
        connectors[skeleton_id].append(tuple(row))

    # Roots, linked nodes and split nodes of the requested skeletons. Selecting
    # the linked nodes by ID is much faster than testing each node of the
    # skeletons for links.
    cursor.execute('''
        SELECT t.skeleton_id, t.id, t.parent_id, t.user_id, t.location_x,
            t.location_y, t.location_z, t.radius, t.confidence {edition_time}
        FROM treenode t
        WHERE t.id = ANY(%(linked_ids)s::bigint[])
        UNION
        SELECT t.skeleton_id, t.id, t.parent_id, t.user_id, t.location_x,
            t.location_y, t.location_z, t.radius, t.confidence {edition_time}
        FROM treenode t
        WHERE t.skeleton_id = ANY(%(skeleton_ids)s::bigint[])
        AND (t.parent_id IS NULL OR t.id = ANY(%(split_node_ids)s::bigint[]))
        {order}
    '''.format(**{
        'edition_time': ', t.edition_time' if with_edition_times else '',
        'order': 'ORDER BY 2' if ordered else '',
    }), {
        'linked_ids': list(set(row[1] for row in link_rows)),
        'skeleton_ids': skeleton_ids,
        'split_node_ids': split_node_ids or [],
    })
    for row in cursor.fetchall():
        nodes[row[0]].append(tuple(row[1:]))

    # For skeletons with split nodes, map each returned node to its nearest
    # returned ancestor. This needs the parents of all their nodes.
    reduced_parents:Dict[int, List] = {}
    split_node_id_set = set(split_node_ids or [])
    split_skeleton_ids = [skeleton_id for skeleton_id, rows in nodes.items()
            if any(row[0] in split_node_id_set for row in rows)]
    if split_skeleton_ids:
        cursor.execute('''
            SELECT t.id, t.parent_id
            FROM treenode t
            WHERE t.skeleton_id = ANY(%(skeleton_ids)s::bigint[])
        ''', {
            'skeleton_ids': split_skeleton_ids,
        })
        parents = dict(cursor.fetchall())
        for skeleton_id in split_skeleton_ids:
            reduced_parents[skeleton_id] = _get_reduced_parents(parents,
                    set(row[0] for row in nodes[skeleton_id]))

    # Skeletons without nodes return empty lists, if they exist
    missing = [skeleton_id for skeleton_id in skeleton_ids if skeleton_id not in nodes]
    if missing:
        existing = set(ClassInstance.objects.filter(pk__in=missing).values_list('id', flat=True))
        for skeleton_id in missing:
            if skeleton_id not in existing:
                raise Http404(f"Skeleton #{skeleton_id} doesn't exist")

    return {skeleton_id: (tuple(nodes[skeleton_id]), tuple(connectors[skeleton_id]),
            {}, [], []) for skeleton_id in skeleton_ids}, reduced_parents


def _compact_skeleton(project_id, skeleton_id, with_connectors=True,
        with_tags=True, with_history=False, with_merge_history=True,
        with_reviews=False, with_annotations=False, with_user_info=False,
        ordered=False, scale=None, with_edition_times=False,
        with_relation_ids=False, with_link_confidence=False,
        with_partner_counts=False) -> Tuple[Tuple, Tuple, DefaultDict[Any, List], List, List]:
    """Get a compact treenode representation of a skeleton

    The returned data can optionally with the history of individual nodes and
    connector, reviews and annotationss. Note this function is performance
    critical! Returns, in JSON:

      [[nodes], [connectors], {nodeID: [tags]}, [reviews], [annotations]]

    with connectors and tags being empty when 0 == with_connectors and 0 ==
    with_tags, respectively.

    Each element in the [connectors] array has the following form, with the
    third element representing the connector link as 0 = presynaptic, 1 =
    postsynaptic, 2 = gap junction, 3 = desmosome, 4 = mitochondria, -1 = other:

    [treenode_id, connector_id, 0|1|2|-1, location_x, location_y, location_z]

    Optionally, the user ID, the link confidence and the partner counts are
    appended to each connector row, in this order. Partner counts are a list
    of five numbers: the number of other links to the same connector with the
    partner relation of a link's relation (see KNOWN_LINK_PAIRS), for each link
    confidence 1-5. Link confidence and partner counts aren't available with
    history data.

    If history data is requested, each row contains a validity interval. Note
    that for the live table entry (the currently valid version), there are
    special semantics for this interval: The upper bound is older than or the
    same as the lower bound. This is done to encode the information of this row
    being the most recent version and including the original creation time at
    the same time, plus it requires less queries on the back-end to retireve
    data. This requires the client to do slightly more work, but unfortunately
    the original creation time is needed for data that was created without
    history tables enabled.
    """

    if with_history and (with_link_confidence or with_partner_counts):
        raise ValueError("Link confidence and partner counts aren't "
                "available with history data")

    cursor = connection.cursor()

    if not with_history:
        cursor.execute('''
            SELECT id, parent_id, user_id,
                location_x{scale}, location_y{scale}, location_z{scale},
                radius{scale}, confidence {edition_time}
            FROM treenode
            WHERE skeleton_id = %(skeleton_id)s
            {order}
        '''.format(**{
            'order': 'ORDER BY id' if ordered else '',
            'scale': '*%(scale)s' if scale else '',
            'edition_time': ', edition_time' if with_edition_times else '',
        }), {
            'skeleton_id': skeleton_id,
            'scale': scale,
        })

        nodes = tuple(cursor.fetchall())
    else:
        params = {
            'skeleton_id': skeleton_id,
            'scale': scale,
        }
        # Get present and historic nodes. If a historic validity range is empty
        # (e.g. due to a change in the same transaction), the edition time is
        # taken for both start and end validity, because this is what actually
        # happened.
        query = '''
            SELECT
                treenode.id,
                treenode.parent_id,
                treenode.user_id,
                treenode.location_x{scale},
                treenode.location_y{scale},
                treenode.location_z{scale},
                treenode.radius{scale},
                treenode.confidence,
                treenode.edition_time,
                treenode.creation_time,
                1 as ordering
            FROM treenode
            WHERE treenode.skeleton_id = %(skeleton_id)s
            UNION ALL
            SELECT
                treenode__history.id,
                treenode__history.parent_id,
                treenode__history.user_id,
                treenode__history.location_x{scale},
                treenode__history.location_y{scale},
                treenode__history.location_z{scale},
                treenode__history.radius{scale},
                treenode__history.confidence,
                COALESCE(lower(treenode__history.sys_period), treenode__history.edition_time),
                COALESCE(upper(treenode__history.sys_period), treenode__history.edition_time),
                2 as ordering
            FROM treenode__history
            WHERE treenode__history.skeleton_id = %(skeleton_id)s
        '''.format(**{
            'scale': '*%(scale)s' if scale else '',
        })

        if with_merge_history:
            query = '''
                {query}
                UNION ALL
                SELECT
                    th.id,
                    th.parent_id,
                    th.user_id,
                    th.location_x{scale},
                    th.location_y{scale},
                    th.location_z{scale},
                    th.radius{scale},
                    th.confidence,
                    COALESCE(lower(th.sys_period), th.edition_time),
                    COALESCE(upper(th.sys_period), th.edition_time),
                    3 as ordering
                FROM treenode__history th
                JOIN treenode t
                    ON th.id = t.id
                    AND t.skeleton_id = %(skeleton_id)s
                    AND th.skeleton_id <> t.skeleton_id
            '''.format(**{
                'query': query,
                'scale': '*%(scale)s' if scale else '',
            })

        query = """
            {query}
            {order}
        """.format(**{
            'query': query,
            'order': 'ORDER BY treenode.id, ordering' if ordered else 'ORDER BY ordering',
        })

        cursor.execute(query, params)

        nodes = tuple(cursor.fetchall())

    if 0 == len(nodes):
        # Check if the skeleton exists
        if 0 == ClassInstance.objects.filter(pk=skeleton_id).count():
            raise Http404(f"Skeleton #{skeleton_id} doesn't exist")
        # Otherwise returns an empty list of nodes

    connectors:Tuple = ()
    tags:DefaultDict[Any, List] = defaultdict(list)
    reviews = []

    if with_connectors or with_tags or with_annotations:
        # postgres is caching this query
        cursor.execute("""
            SELECT relation_name, id FROM relation WHERE project_id=%(project_id)s
        """, {
            'project_id': project_id,
        })
        relations = dict(cursor.fetchall())

    if with_connectors:
        # Fetch all connectors with their partner treenode IDs
        relation_ids, map_relation = _get_link_relations(relations, with_relation_ids)
        if not with_history:
            user_select = ', tc.user_id' if with_user_info else ''
            confidence_select = ', tc.confidence' if with_link_confidence else ''
            partner_relations = {}
            if with_partner_counts:
                # Count the other links to the same connector that have the
                # partner relation of a link's relation, by their confidence.
                partner_relations = _get_partner_relations(relations)
                partner_select = ', partners.counts'
                partner_join = '''
                    LEFT JOIN LATERAL (
                        SELECT ARRAY[{counts}] AS counts
                        FROM treenode_connector p
                        JOIN UNNEST(%(partner_relation_ids)s::bigint[],
                                %(partner_relation_partner_ids)s::bigint[])
                            AS pr(relation_id, partner_id)
                            ON pr.relation_id = tc.relation_id
                            AND p.relation_id = pr.partner_id
                        WHERE p.connector_id = tc.connector_id
                        AND p.id <> tc.id
                    ) partners ON TRUE
                '''.format(counts=', '.join(
                        f'count(*) FILTER (WHERE p.confidence = {confidence})'
                        for confidence in range(1, 6)))
            else:
                partner_select = ''
                partner_join = ''
            cursor.execute('''
                SELECT tc.treenode_id, tc.connector_id, tc.relation_id,
                    c.location_x{scale}, c.location_y{scale}, c.location_z{scale}
                    {user_select}{confidence_select}{partner_select}{edition_time}
                FROM treenode_connector tc
                JOIN connector c
                    ON tc.connector_id = c.id
                {partner_join}
                WHERE tc.skeleton_id = %(skeleton_id)s
                AND tc.relation_id = ANY(%(relation_ids)s::bigint[])
            '''.format(**{
                'user_select': user_select,
                'confidence_select': confidence_select,
                'partner_select': partner_select,
                'partner_join': partner_join,
                'scale': '*%(scale)s' if scale else '',
                'edition_time': ', c.edition_time' if with_edition_times else '',
            }), {
                'skeleton_id': skeleton_id,
                'relation_ids': relation_ids,
                'partner_relation_ids': list(partner_relations.keys()),
                'partner_relation_partner_ids': list(partner_relations.values()),
                'scale': scale,
            })

            # The edition time isn't part of the result rows
            n_columns = 6 + sum((with_user_info, with_link_confidence,
                    with_partner_counts))
            connectors = tuple((row[0], row[1], map_relation(row[2])) +
                    tuple(row[3:n_columns]) for row in cursor.fetchall())
        else:
            params = {
                'skeleton_id': skeleton_id,
                'relation_ids': relation_ids,
                'scale': scale,
            }
            user_select = ', links.user_id' if with_user_info else ''

            # Get present and historic connectors. If a historic validity range
            # is empty (e.g. due to a change in the same transaction), the
            # edition time is taken for both start and end validity, because
            # this is what actually happened.
            query = '''
                SELECT links.treenode_id, links.connector_id, links.relation_id,
                        c.location_x{scale}, c.location_y{scale}, c.location_z{scale},
                        links.valid_from, links.valid_to
                        {user_select}
                FROM (
                    SELECT tc.treenode_id, tc.connector_id, tc.relation_id,
                        tc.edition_time, tc.creation_time, tc.user_id,
                        1 AS ordering
                    FROM treenode_connector tc
                    WHERE tc.skeleton_id = %(skeleton_id)s
                    UNION ALL
                    SELECT tc.treenode_id, tc.connector_id, tc.relation_id,
                        COALESCE(lower(tc.sys_period), tc.edition_time),
                        COALESCE(upper(tc.sys_period), tc.edition_time),
                        tc.user_id, 2 AS ordering
                    FROM treenode_connector__history tc
                    WHERE tc.skeleton_id = %(skeleton_id)s
                    {extra_query}
                    {order}
                ) links(treenode_id, connector_id, relation_id, valid_from, valid_to, user_id)
                JOIN connector__with_history c
                    ON links.connector_id = c.id
                WHERE links.relation_id = ANY(%(relation_ids)s::bigint[])
            '''

            if with_merge_history:
                merge_user_select = ', tch.user_id' if with_user_info else ''
                extra_query = '''
                    UNION ALL
                    SELECT tch.treenode_id, tch.connector_id, tch.relation_id,
                        COALESCE(lower(tch.sys_period), tch.edition_time),
                        COALESCE(upper(tch.sys_period), tch.edition_time),
                        tch.user_id, 3 AS ordering
                    FROM treenode_connector__history tch
                    JOIN treenode_connector tc
                        ON tc.id = tch.id
                        AND tc.skeleton_id = %(skeleton_id)s
                        AND tch.skeleton_id <> tc.skeleton_id
                '''
            else:
                extra_query = ''

            cursor.execute(query.format(**{
                'extra_query': extra_query,
                'user_select': user_select,
                'order': 'ORDER BY 1, ordering' if ordered else 'ORDER BY ordering',
                'scale': '*%(scale)s' if scale else '',
            }), params)

            if with_user_info:
                connectors = tuple((row[0], row[1], map_relation(row[2]), row[3], row[4], row[5], row[6], row[7], row[8]) for row in cursor.fetchall())
            else:
                connectors = tuple((row[0], row[1], map_relation(row[2]), row[3], row[4], row[5], row[6], row[7]) for row in cursor.fetchall())

    if with_tags:
        history_suffix = '__with_history' if with_history else ''
        t_history_query = ', tci.edition_time' if with_history else ''
        user_select = ', tci.user_id' if with_user_info else ''
        # Fetch all node tags
        cursor.execute('''
            SELECT c.name, tci.treenode_id
                   {history_query}
                   {user_select}
            FROM treenode{history_suffix} t,
                 treenode_class_instance{history_suffix} tci,
                 class_instance{history_suffix} c
            WHERE t.skeleton_id = %(skeleton_id)s
              AND t.id = tci.treenode_id
              AND tci.relation_id = %(relation_id)s
              AND c.id = tci.class_instance_id
            {order}
        '''.format(**{
            'history_query': t_history_query,
            'history_suffix': history_suffix,
            'user_select': user_select,
            'order': 'ORDER BY tci.treenode_id ASC' if ordered else '',
            'edition_time': ', c.edition_time' if with_edition_times else '',
        }), {
            'skeleton_id': skeleton_id,
            'relation_id': relations['labeled_as'],
        })

        if with_history:
            if with_user_info:
                for row in cursor.fetchall():
                    tags[row[0]].append([row[1], row[2], row[3]])
            else:
                for row in cursor.fetchall():
                    tags[row[0]].append([row[1], row[2]])
        else:
            if with_user_info:
                for row in cursor.fetchall():
                    tags[row[0]].append([row[1], row[2]])
            else:
                for row in cursor.fetchall():
                    tags[row[0]].append(row[1])

    if with_reviews:
        r_history_query = ', r.review_time' if with_history else ''
        history_suffix = '__with_history' if with_history else ''
        cursor.execute(f"""
            SELECT r.treenode_id, r.id, r.reviewer_id{r_history_query}
            FROM review{history_suffix} r
            WHERE r.skeleton_id = %s
        """, [skeleton_id])

        for r in cursor.fetchall():
            reviews.append(r)

    annotations:List[Optional[Tuple]] = []
    if with_annotations:
        history_suffix = '__with_history' if with_history else ''
        link_history_query = ', annotation_link.edition_time' if with_history else ''
        user_select = ', neuron_link.user_id' if with_user_info else ''
        # Fetch all node tags
        cursor.execute(f'''
            SELECT annotation_link.class_instance_b
                   {link_history_query}
                   {user_select}
            FROM class_instance_class_instance{history_suffix} neuron_link
            JOIN class_instance_class_instance{history_suffix} annotation_link
                ON annotation_link.class_instance_a = neuron_link.class_instance_b
            WHERE neuron_link.class_instance_a = %(skeleton_id)s
              AND neuron_link.relation_id = %(model_of)s
              AND annotation_link.relation_id = %(annotated_with)s
        ''', {
            'skeleton_id': skeleton_id,
            'model_of': relations['model_of'],
            'annotated_with': relations['annotated_with']
        })

        annotations = list(cursor.fetchall())

    return nodes, connectors, tags, reviews, annotations


def _compact_arbor(project_id=None, skeleton_id=None, with_nodes=None,
        with_connectors=None, with_tags=None, with_time=None, ordered=False,
        with_halflinks=False) -> Tuple[Tuple, List, DefaultDict[Any, List]]:
    """
    Performance-critical function. Do not edit unless to improve performance.
    Returns, in JSON, [[nodes], [connections], {nodeID: [tags]}],
    with connections being empty when 0 == with_connectors,
    and the dict of node tags being empty 0 == with_tags, respectively.

    The difference between this function and the compact_skeleton function is that
    the connections contain the whole chain from the skeleton of interest to the
    partner skeleton:
    [treenode_id, confidence,
     connector_id,
     confidence, treenode_id, skeleton_id,
     relation_id, relation_id]
    where the first 2 values are from the given skeleton_id,
    then the connector_id,
    then the next 3 values are from the partner skeleton,
    and finally the two relations: first for the given skeleton_id and then for the other skeleton.
    The relation_id is 0 for pre and 1 for post. If <with_time> is truthy, each
    row will also contain both the creation time and edition time as last
    elements.
    """

    # Sanitize
    project_id = int(project_id)
    skeleton_id = int(skeleton_id)
    with_nodes = int(with_nodes)
    with_connectors = int(with_connectors)
    with_tags = int(with_tags)

    cursor = connection.cursor()

    nodes:Tuple = ()
    connectors = []
    tags:DefaultDict[Any, List] = defaultdict(list)

    if 0 != with_nodes:
        if with_time:
            extra_fields = ", date_part('EPOCH', creation_time), date_part('EPOCH', edition_time)"
        else:
            extra_fields = ''

        cursor.execute('''
            SELECT id, parent_id, user_id,
                location_x, location_y, location_z,
                radius, confidence{extra_fields}
            FROM treenode
            WHERE skeleton_id = %(skeleton_id)s
            {order}
        '''.format(**{
            'extra_fields': extra_fields,
            'order': 'ORDER BY id' if ordered else ''
        }), {
            'skeleton_id': skeleton_id
        })

        nodes = tuple(cursor.fetchall())

        if 0 == len(nodes):
            # Check if the skeleton exists
            if 0 == ClassInstance.objects.filter(pk=skeleton_id).count():
                raise Exception("Skeleton #%s doesn't exist" % skeleton_id)
            # Otherwise returns an empty list of nodes

    if 0 != with_connectors or 0 != with_tags:
        # postgres is caching this query
        cursor.execute("SELECT relation_name, id FROM relation WHERE project_id=%s" % project_id)
        relations = dict(cursor.fetchall())

    if 0 != with_connectors:
        # Fetch all inputs and outputs, optionally also those connectors that
        # have only one treenode linked.
        pre = relations['presynaptic_to']
        post = relations['postsynaptic_to']

        if with_halflinks:
            cursor.execute('''
                SELECT tc1.treenode_id, tc1.confidence,
                       tc1.connector_id,
                       tc2.confidence, tc2.treenode_id, tc2.skeleton_id,
                       tc1.relation_id, tc2.relation_id
                FROM treenode_connector tc1
                LEFT JOIN treenode_connector tc2
                    ON tc2.connector_id = tc1.connector_id
                    AND tc1.id != tc2.id
                WHERE tc1.skeleton_id = %(skeleton_id)s
                  AND tc1.relation_id IN (%(pre)s, %(post)s)
                {order}
            '''.format(**{
                'order': 'ORDER BY tc1.treenode_id' if ordered else ''
            }), {
                'skeleton_id': skeleton_id,
                'pre': pre,
                'post': post,
            })

            for row in cursor.fetchall():
                # Ignore all other kinds of relation pairs (there shouldn't be any)
                if row[6] == pre and row[7] in (post, None):
                    connectors.append((row[0], row[1], row[2], row[3], row[4], row[5], 0, 1))
                elif row[6] == post and row[7] in (pre, None):
                    connectors.append((row[0], row[1], row[2], row[3], row[4], row[5], 1, 0))
        else:
            cursor.execute('''
                SELECT tc1.treenode_id, tc1.confidence,
                       tc1.connector_id,
                       tc2.confidence, tc2.treenode_id, tc2.skeleton_id,
                       tc1.relation_id, tc2.relation_id
                FROM treenode_connector tc1,
                     treenode_connector tc2
                WHERE tc1.skeleton_id = %(skeleton_id)s
                  AND tc1.id != tc2.id
                  AND tc1.connector_id = tc2.connector_id
                  AND tc1.relation_id IN (%(pre)s, %(post)s)
                {order}
            '''.format(**{
                'order': 'ORDER BY tc1.treenode_id' if ordered else ''
            }), {
                'skeleton_id': skeleton_id,
                'pre': pre,
                'post': post,
            })

            for row in cursor.fetchall():
                # Ignore all other kinds of relation pairs (there shouldn't be any)
                if row[6] == pre and row[7] == post:
                    connectors.append((row[0], row[1], row[2], row[3], row[4], row[5], 0, 1))
                elif row[6] == post and row[7] == pre:
                    connectors.append((row[0], row[1], row[2], row[3], row[4], row[5], 1, 0))

    if 0 != with_tags:
        # Fetch all node tags
        cursor.execute('''
            SELECT c.name, tci.treenode_id
            FROM treenode t,
                 treenode_class_instance tci,
                 class_instance c
            WHERE t.skeleton_id = %(skeleton_id)s
              AND t.id = tci.treenode_id
              AND tci.relation_id = %(relation_id)s
              AND c.id = tci.class_instance_id
            {order}
        '''.format(**{
            'order': 'ORDER BY tci.treenode_id' if ordered else '',
        }), {
            'skeleton_id': skeleton_id,
            'relation_id': relations['labeled_as'],
        })

        for row in cursor.fetchall():
            tags[row[0]].append(row[1])

    return nodes, connectors, tags


@requires_user_role(UserRole.Browse)
def compact_arbor(request:HttpRequest, project_id=None, skeleton_id=None, with_nodes=None, with_connectors=None, with_tags=None) -> JsonResponse:
    data = request.POST if request.method == 'POST' else request.GET
    with_time = get_request_bool(data, "with_time", False)
    with_halflinks = get_request_bool(data, "with_halflinks", False)
    ordered = get_request_bool(data, "ordered", False)
    nodes, connectors, tags = _compact_arbor(project_id, skeleton_id,
            with_nodes, with_connectors, with_tags, with_time, ordered,
            with_halflinks)
    return JsonResponse((nodes, connectors, tags), safe=False,
            json_dumps_params={
                'separators': (',', ':')
            })


def _treenode_time_bins(skeleton_id=None) -> DefaultDict[Any, List]:
    """ Return a map of time bins (minutes) vs. list of nodes. """
    minutes:DefaultDict[Any, List] = defaultdict(list)
    epoch = datetime.fromtimestamp(0, timezone.utc)

    for row in Treenode.objects.filter(skeleton_id=int(skeleton_id)).values_list('id', 'creation_time'):
        minutes[int((row[1] - epoch).total_seconds() / 60)].append(row[0])

    return minutes


@requires_user_role([UserRole.Browse])
def treenode_time_bins(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:
    minutes = _treenode_time_bins(skeleton_id)
    return JsonResponse(minutes, safe=False, json_dumps_params={
        'separators': (',', ':')
    })


@requires_user_role([UserRole.Browse])
def compact_arbor_with_minutes(request:HttpRequest, project_id=None, skeleton_id=None,
        with_nodes=None, with_connectors=None, with_tags=None) -> JsonResponse:
    ordered = get_request_bool(request.GET, "ordered", False)
    nodes, connectors, tags = _compact_arbor(project_id, skeleton_id,
            with_nodes, with_connectors, with_tags, ordered=ordered)
    minutes = _treenode_time_bins(skeleton_id)
    return JsonResponse((nodes, connectors, tags, minutes), safe=False,
            json_dumps_params={
                'separators': (',', ':')
            })


# DEPRECATED. Will be removed.
def _skeleton_for_3d_viewer(skeleton_id, project_id, with_connectors=True, lean=0, all_field=False) -> Tuple[Any, Tuple, DefaultDict[Any, List], List, Any]:
    """ with_connectors: when False, connectors are not returned
        lean: when not zero, both connectors and tags are returned as empty arrays. """
    skeleton_id = int(skeleton_id) # sanitize
    cursor = connection.cursor()

    # Fetch the neuron name
    cursor.execute(
        '''SELECT name
           FROM class_instance ci,
                class_instance_class_instance cici
           WHERE cici.class_instance_a = %s
             AND cici.class_instance_b = ci.id
        ''' % skeleton_id)
    row = cursor.fetchone()
    if not row:
        # Check that the skeleton exists
        cursor.execute('''SELECT id FROM class_instance WHERE id=%s''' % skeleton_id)
        if not cursor.fetchone():
            raise Exception("Skeleton #%s doesn't exist!" % skeleton_id)
        else:
            raise Exception("No neuron found for skeleton #%s" % skeleton_id)

    name = row[0]

    if all_field:
        added_fields = ', creation_time, edition_time'
    else:
        added_fields = ''

    # Fetch all nodes, with their tags if any
    cursor.execute(
        '''SELECT id, parent_id, user_id, location_x, location_y, location_z, radius, confidence %s
          FROM treenode
          WHERE skeleton_id = %s
        ''' % (added_fields, skeleton_id) )

    # array of properties: id, parent_id, user_id, x, y, z, radius, confidence
    nodes = tuple(cursor.fetchall())

    tags:DefaultDict[Any, List] = defaultdict(list) # node ID vs list of tags
    connectors = []

    # Get all reviews for this skeleton
    if all_field:
        reviews = get_treenodes_to_reviews_with_time(skeleton_ids=[skeleton_id])
    else:
        reviews = get_treenodes_to_reviews(skeleton_ids=[skeleton_id])

    if 0 == lean:  # meaning not lean
        # Text tags
        cursor.execute("SELECT id FROM relation WHERE project_id=%s AND relation_name='labeled_as'" % int(project_id))
        labeled_as = cursor.fetchall()[0][0]

        cursor.execute(
             ''' SELECT treenode_class_instance.treenode_id, class_instance.name
                 FROM treenode, class_instance, treenode_class_instance
                 WHERE treenode.skeleton_id = %s
                   AND treenode.id = treenode_class_instance.treenode_id
                   AND treenode_class_instance.class_instance_id = class_instance.id
                   AND treenode_class_instance.relation_id = %s
             ''' % (skeleton_id, labeled_as))

        for row in cursor.fetchall():
            tags[row[1]].append(row[0])

        if with_connectors:
            if all_field:
                added_fields = ', c.creation_time'
            else:
                added_fields = ''

            # Fetch all connectors with their partner treenode IDs
            cursor.execute(
                ''' SELECT tc.treenode_id, tc.connector_id, r.relation_name,
                           c.location_x, c.location_y, c.location_z %s
                    FROM treenode_connector tc,
                         connector c,
                         relation r
                    WHERE tc.skeleton_id = %s
                      AND tc.connector_id = c.id
                      AND tc.relation_id = r.id
                ''' % (added_fields, skeleton_id) )
            # Above, purposefully ignoring connector tags. Would require a left outer join on the inner join of connector_class_instance and class_instance, and frankly connector tags are pointless in the 3d viewer.

            # List of (treenode_id, connector_id, relation_id, x, y, z)n with relation_id replaced by 0 (presynaptic) or 1 (postsynaptic)
            # 'presynaptic_to' has an 'r' at position 1:
            for row in cursor.fetchall():
                x, y, z = map(float, (row[3], row[4], row[5]))
                connectors.append((row[0],
                                   row[1],
                                   0 if 'r' == row[2][1] else 1,
                                   x, y, z,
                                   row[6] if all_field else None))
            return name, nodes, tags, connectors, reviews

    return name, nodes, tags, connectors, reviews


# DEPRECATED. Will be removed.
@requires_user_role([UserRole.Annotate, UserRole.Browse])
def skeleton_for_3d_viewer(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:
    return JsonResponse(_skeleton_for_3d_viewer(skeleton_id, project_id,
            with_connectors=request.POST.get('with_connectors', True),
            lean=int(request.POST.get('lean', 0)),
            all_field=request.POST.get('all_fields', False)),
            safe=False,
            json_dumps_params={
                'separators': (',', ':')
            })

# DEPRECATED. Will be removed.
@requires_user_role([UserRole.Annotate, UserRole.Browse])
def skeleton_with_metadata(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:

    def default(obj) -> int:
        """Default JSON serializer."""
        import calendar
        import datetime

        if isinstance(obj, datetime.datetime):
            if obj.utcoffset() is not None:
                obj = obj - obj.utcoffset()  # type: ignore
            millis = int(
                calendar.timegm(obj.timetuple()) * 1000 +
                obj.microsecond / 1000
            )
        return millis

    return JsonResponse(
        _skeleton_for_3d_viewer(skeleton_id, project_id, with_connectors=True, lean=0, all_field=True),
        safe=True,
        json_dumps_params={
            'separators': (',', ':'),
            'default': default
        },
    )

def _measure_skeletons(skeleton_ids) -> Dict[Any, Any]:
    if not skeleton_ids:
        raise Exception("Must provide the ID of at least one skeleton.")

    skids_string = ",".join(map(str, skeleton_ids))

    cursor = connection.cursor()
    cursor.execute('''
    SELECT id, parent_id, skeleton_id, location_x, location_y, location_z
    FROM treenode
    WHERE skeleton_id IN (%s)
    ''' % skids_string)

    # TODO should be all done with numpy,
    # TODO  by partitioning the skeleton into sequences of x,y,z representing the slabs
    # TODO  and then convolving them.

    class Node():
        def __init__(self, parent_id, x, y, z):
            self.parent_id = parent_id
            self.x = x
            self.y = y
            self.z = z
            self.wx = x  # weighted average of itself and neighbors
            self.wy = y
            self.wz = z
            self.children:Dict[Any, float] = {}  # node ID vs distance - is first type an int or an str?

    class Skeleton():
        def __init__(self):
            self.nodes:Dict[Any, Node] = {}
            self.raw_cable = 0.0
            self.smooth_cable = 0.0
            self.principal_branch_cable = 0.0
            self.n_ends = 0
            self.n_branch = 0
            self.n_pre = 0
            self.n_post = 0

    skeletons:Dict[Any, Skeleton] = {}  # skeleton ID vs (node ID vs Node)
    for row in cursor.fetchall():
        if row[2] not in skeletons:
            skeleton = Skeleton()
            skeletons[row[2]] = skeleton
        else:
            skeleton = skeletons[row[2]]
        skeleton.nodes[row[0]] = Node(row[1], row[3], row[4], row[5])

    for skeleton in skeletons.values():
        nodes = skeleton.nodes
        tree = nx.DiGraph()
        root = None
        # Accumulate children
        for nodeID, node in nodes.items():
            if not node.parent_id:
                root = nodeID
                continue
            tree.add_edge(node.parent_id, nodeID)
            parent = nodes[node.parent_id]
            distance = sqrt(  pow(node.x - parent.x, 2)
                            + pow(node.y - parent.y, 2)
                            + pow(node.z - parent.z, 2))
            parent.children[nodeID] = distance
            # Measure raw cable, given that we have the parent already
            skeleton.raw_cable += distance
        # Utilize accumulated children and the distances to them
        for nodeID, node in nodes.items():
            # Count end nodes and branch nodes
            n_children = len(node.children)
            if not node.parent_id:
                if 1 == n_children:
                    skeleton.n_ends += 1
                    continue
                if n_children > 2:
                    skeleton.n_branch += 1
                    continue
                # Else, if 2 == n_children, the root node is in the middle of the skeleton, being a slab node
            elif 0 == n_children:
                skeleton.n_ends += 1
                continue
            elif n_children > 1:
                skeleton.n_branch += 1
                continue
            # Compute weighted position for slab nodes only
            # (root, branch and end nodes do not move)
            oids = node.children.copy()
            if node.parent_id:
                oids[node.parent_id] = skeleton.nodes[node.parent_id].children[nodeID]
            sum_distances = sum(oids.values())
            wx, wy, wz = 0, 0, 0
            for oid, distance in oids.items():
                other = skeleton.nodes[oid]
                w = distance / sum_distances if sum_distances != 0 else 0
                wx += other.x * w
                wy += other.y * w
                wz += other.z * w
            node.wx = node.x * 0.4 + wx * 0.6
            node.wy = node.y * 0.4 + wy * 0.6
            node.wz = node.z * 0.4 + wz * 0.6
        # Find out nodes that belong to the principal branch
        principal_branch_nodes = set(sorted(partition(tree, root), key=len)[-1])
        # Compute smoothed cable length, also for principal branch
        for nodeID, node in nodes.items():
            if not node.parent_id:
                # root node
                continue
            parent = nodes[node.parent_id]
            length = sqrt(  pow(node.wx - parent.wx, 2)
                          + pow(node.wy - parent.wy, 2)
                          + pow(node.wz - parent.wz, 2))
            skeleton.smooth_cable += length
            if nodeID in principal_branch_nodes:
                skeleton.principal_branch_cable += length

    # Count inputs
    cursor.execute('''
    SELECT tc.skeleton_id, count(tc.skeleton_id)
    FROM treenode_connector tc,
         relation r
    WHERE tc.skeleton_id IN (%s)
      AND tc.relation_id = r.id
      AND r.relation_name = 'postsynaptic_to'
    GROUP BY tc.skeleton_id
    ''' % skids_string)

    for row in cursor.fetchall():
        skeletons[row[0]].n_pre = row[1]

    # Count outputs
    cursor.execute('''
    SELECT tc1.skeleton_id, count(tc1.skeleton_id)
    FROM treenode_connector tc1,
         treenode_connector tc2,
         relation r1,
         relation r2
    WHERE tc1.skeleton_id IN (%s)
      AND tc1.connector_id = tc2.connector_id
      AND tc1.relation_id = r1.id
      AND r1.relation_name = 'presynaptic_to'
      AND tc2.relation_id = r2.id
      AND r2.relation_name = 'postsynaptic_to'
      GROUP BY tc1.skeleton_id
    ''' % skids_string)

    for row in cursor.fetchall():
        skeletons[row[0]].n_post = row[1]

    return skeletons


@requires_user_role([UserRole.Annotate, UserRole.Browse])
def measure_skeletons(request:HttpRequest, project_id=None) -> JsonResponse:
    skeleton_ids = tuple(int(v) for k,v in request.POST.items() if k.startswith('skeleton_ids['))

    def asRow(skid, sk):
        return (skid, int(sk.raw_cable), int(sk.smooth_cable), sk.n_pre, sk.n_post, len(sk.nodes), sk.n_branch, sk.n_ends, sk.principal_branch_cable)
    return JsonResponse([asRow(skid, sk) for skid, sk in _measure_skeletons(skeleton_ids).items()], safe=False)


def _skeleton_neuroml_cell(skeleton_id, preID, postID):
    skeleton_id = int(skeleton_id)  # sanitize
    cursor = connection.cursor()

    cursor.execute('''
    SELECT id, parent_id, location_x, location_y, location_z, radius
    FROM treenode
    WHERE skeleton_id = %s
    ''' % skeleton_id)
    nodes = {row[0]: (row[1], (row[2], row[3], row[4]), row[5]) for row in cursor.fetchall()}

    cursor.execute('''
    SELECT tc.treenode_id, tc.connector_id, tc.relation_id
    FROM treenode_connector tc
    WHERE tc.skeleton_id = %s
      AND (tc.relation_id = %s OR tc.relation_id = %s)
    ''' % (skeleton_id, preID, postID))
    pre:DefaultDict[Any, List] = defaultdict(list) # treenode ID vs list of connector ID
    post:DefaultDict[Any, List] = defaultdict(list) # incomplete type
    for row in cursor.fetchall():
        if row[2] == preID:
            pre[row[0]].append(row[1])
        else:
            post[row[0]].append(row[1])

    return neuroml_single_cell(skeleton_id, nodes, pre, post)


@requires_user_role(UserRole.Browse)
def skeletons_neuroml(request:HttpRequest, project_id=None) -> HttpResponse:
    """ Export a list of skeletons each as a Cell in NeuroML. """
    project_id = int(project_id) # sanitize
    skeleton_ids = tuple(int(v) for k,v in request.POST.items() if k.startswith('skids['))

    cursor = connection.cursor()

    relations = get_relation_to_id_map(project_id, ('presynaptic_to', 'postsynaptic_to'), cursor)
    preID = relations['presynaptic_to']
    postID = relations['postsynaptic_to']

    # TODO could certainly fetch all nodes and synapses in one single query and then split them up.
    cells = (_skeleton_neuroml_cell(skeleton_id, preID, postID) for skeleton_id in skeleton_ids)

    response = HttpResponse(content_type='text/txt')
    response['Content-Disposition'] = 'attachment; filename="data.neuroml"'

    neuroml_network(cells, response)

    return response


@requires_user_role(UserRole.Browse)
def export_neuroml_level3_v181(request:HttpRequest, project_id=None) -> HttpResponse:
    """Export the NeuroML Level 3 version 1.8.1 representation of one or more skeletons.
    Considers synapses among the requested skeletons only. """
    skeleton_ids = tuple(int(v) for v in request.POST.getlist('skids[]'))
    mode = int(request.POST.get('mode'))
    skeleton_strings = ",".join(map(str, skeleton_ids))
    cursor = connection.cursor()

    relations = get_relation_to_id_map(project_id, ('presynaptic_to', 'postsynaptic_to'), cursor)
    presynaptic_to = relations['presynaptic_to']
    postsynaptic_to = relations['postsynaptic_to']

    cursor.execute('''
    SELECT cici.class_instance_a, ci.name
    FROM class_instance_class_instance cici,
         class_instance ci,
         relation r
    WHERE cici.class_instance_a IN (%s)
      AND cici.class_instance_b = ci.id
      AND cici.relation_id = r.id
      AND r.relation_name = 'model_of'
    ''' % skeleton_strings)

    neuron_names = dict(cursor.fetchall())

    skeleton_query = '''
        SELECT id, parent_id, location_x, location_y, location_z,
               radius, skeleton_id
        FROM treenode
        WHERE skeleton_id IN (%s)
        ORDER BY skeleton_id
        ''' % skeleton_strings

    if 0 == mode:
        cursor.execute('''
        SELECT treenode_id, connector_id, relation_id, skeleton_id
        FROM treenode_connector
        WHERE skeleton_id IN (%s)
          AND (relation_id = %s OR relation_id = %s)
        ''' % (skeleton_strings, presynaptic_to, postsynaptic_to))

        # Dictionary of connector ID vs map of relation_id vs list of treenode IDs
        connectors:DefaultDict = defaultdict(partial(defaultdict, list))

        for row in cursor.fetchall():
            connectors[row[1]][row[2]].append((row[0], row[3]))

        # Dictionary of presynaptic skeleton ID vs map of postsynaptic skeleton ID vs list of tuples with presynaptic treenode ID and postsynaptic treenode ID.
        connections:DefaultDict = defaultdict(partial(defaultdict, list))

        for connectorID, m in connectors.items():
            for pre_treenodeID, skID1 in m[presynaptic_to]:
                for post_treenodeID, skID2 in m[postsynaptic_to]:
                    connections[skID1][skID2].append((pre_treenodeID, post_treenodeID))

        cursor.execute(skeleton_query)

        generator = export_NeuroML_Level3.exportMutual(neuron_names, cursor.fetchall(), connections)

    else:
        if len(skeleton_ids) > 1:
            raise Exception("Expected a single skeleton for mode %s!" % mode)
        input_ids = tuple(int(v) for v in request.POST.getlist('inputs[]', []))
        input_strings = ",".join(map(str, input_ids))
        if 2 == mode:
            constraint = "AND tc2.skeleton_id IN (%s)" % input_strings
        elif 1 == mode:
            constraint = ""
        else:
            raise Exception("Unknown mode %s" % mode)

        cursor.execute('''
        SELECT tc2.skeleton_id, tc1.treenode_id
        FROM treenode_connector tc1,
             treenode_connector tc2
        WHERE tc1.skeleton_id = %s
          AND tc1.connector_id = tc2.connector_id
          AND tc1.treenode_id != tc2.treenode_id
          AND tc1.relation_id = %s
          AND tc2.relation_id = %s
          %s
        ''' % (skeleton_strings, postsynaptic_to, presynaptic_to, constraint))

        # Dictionary of skeleton ID vs list of treenode IDs at which the neuron receives inputs
        inputs:DefaultDict[Any, List] = defaultdict(list)
        for row in cursor.fetchall():
            inputs[row[0]].append(row[1])

        cursor.execute(skeleton_query)

        generator = export_NeuroML_Level3.exportSingle(neuron_names, cursor.fetchall(), inputs)

    response = HttpResponse(generator, content_type='text/plain')
    response['Content-Disposition'] = 'attachment; filename=neuronal-circuit.neuroml'

    return response


@api_view(['GET'])
@requires_user_role(UserRole.Browse)
def skeleton_swc(*args, **kwargs):
    """Export a skeleton as standard SWC file.
    """
    kwargs['format'] = 'swc'
    return export_skeleton_response(*args, **kwargs)


@api_view(['GET'])
@requires_user_role(UserRole.Browse)
def skeleton_eswc(*args, **kwargs):
    """Export an extended SWC file. It includes a creation user name, creation
    timestamp, editor user name and edition time stamp as well as a condidence
    value in range [0,5].
    """
    kwargs['format'] = 'eswc'
    return export_skeleton_response(*args, **kwargs)


def _export_review_skeleton(project_id=None, skeleton_id=None,
                            subarbor_node_id:Optional[int]=None) -> List[Dict]:
    """ Returns a list of segments for the requested skeleton. Each segment
    contains information about the review status of this part of the skeleton.
    If a valid subarbor_node_id is given, only data for the sub-arbor is
    returned that starts at this node.
    """
    # Get all treenodes of the requested skeleton
    cursor = connection.cursor()
    cursor.execute("""
            SELECT
                t.id,
                t.parent_id,
                t.location_x,
                t.location_y,
                t.location_z,
                ARRAY_AGG(svt.orientation),
                ARRAY_AGG(svt.location_coordinate),
                t.user_id
            FROM treenode t
            LEFT OUTER JOIN suppressed_virtual_treenode svt
              ON (t.id = svt.child_id)
            WHERE t.skeleton_id = %s
            GROUP BY t.id;
            """, (skeleton_id,))
    treenodes = cursor.fetchall()
    # Get all reviews for the requested skeleton
    reviews = get_treenodes_to_reviews_with_time(skeleton_ids=[skeleton_id])

    if 0 == len(treenodes):
        return []

    # The root node will be assigned below, depending on retrieved nodes and
    # sub-arbor requests
    root_id = None

    # Add each treenode to a networkx graph and attach reviewer information to
    # it.
    g = nx.DiGraph()
    reviewed = set()
    for t in treenodes:
        # While at it, send the reviewer IDs, which is useful to iterate fwd
        # to the first unreviewed node in the segment.
        g.add_node(t[0], **{
            'id': t[0],
            'x': t[2],
            'y': t[3],
            'z': t[4],
            'rids': reviews[t[0]],
            'sup': [[o, l] for [o, l] in zip(t[5], t[6]) if o is not None],
            'user_id': t[7],
        })
        if reviews[t[0]]:
            reviewed.add(t[0])
        if t[1]:  # if parent
            g.add_edge(t[1], t[0])  # edge from parent to child
        else:
            root_id = t[0]

    if subarbor_node_id and subarbor_node_id != root_id:
        # Make sure the subarbor node ID (if any) is part of this skeleton
        if subarbor_node_id not in g:
            raise ValueError("Supplied subarbor node ID (%s) is not part of "
                             "provided skeleton (%s)" % (subarbor_node_id, skeleton_id))

        # Remove connection to parent
        parent = list(g.predecessors(subarbor_node_id))[0]
        g.remove_edge(parent, subarbor_node_id)
        # Remove all nodes that are upstream from the subarbor node
        to_delete = set()
        to_lookat = [root_id]
        while to_lookat:
            n = to_lookat.pop()
            to_lookat.extend(list(g.successors(n)))
            to_delete.add(n)
        g.remove_nodes_from(to_delete)
        # Replace root id with sub-arbor ID
        root_id=subarbor_node_id

    if not root_id:
        if subarbor_node_id:
            raise ValueError("Couldn't find a reference root node in provided "
                             "skeleton (%s)" % (skeleton_id,))
        else:
            raise ValueError("Couldn't find a reference root node for provided "
                             "subarbor (%s) in provided skeleton (%s)" % (subarbor_node_id, skeleton_id))

    # Create all sequences, as long as possible and always from end towards root
    distances = edge_count_to_root(g, root_node=root_id)  # distance in number of edges from root
    seen:Set = set()
    sequences = []
    # Iterate end nodes sorted from highest to lowest distance to root
    endNodeIDs = list(nID for nID in g.nodes() if is_empty(g.successors(nID)))
    for nodeID in sorted(endNodeIDs, key=distances.get, reverse=True):
        sequence = [g.nodes[nodeID]]
        parents = list(g.predecessors(nodeID))
        while parents:
            parentID = parents[0]
            sequence.append(g.nodes[parentID])
            if parentID in seen:
                break
            seen.add(parentID)
            parents = list(g.predecessors(parentID))

        # Single node sequences are ok
        sequences.append(sequence)

    # Calculate status

    segments:List[Dict] = []
    for sequence in sorted(sequences, key=len, reverse=True):
        segments.append({
            'id': len(segments),
            'sequence': sequence,
            'status': '%.2f' % (100.0 * sum(1 for node in sequence if node['id'] in reviewed) / len(sequence)),
            'nr_nodes': len(sequence)
        })
    return segments

@api_view(['POST'])
@requires_user_role(UserRole.Browse)
def export_review_skeleton(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:
    """Export skeleton as a set of segments with per-node review information.

    Export the skeleton as a list of segments of non-branching node paths,
    with detailed information on reviewers and review times for each node.
    ---
    parameters:
    - name: subarbor_node_id
      description: |
        If provided, only the subarbor starting at this treenode is returned.
      required: false
      type: integer
      paramType: form
    models:
      export_review_skeleton_segment:
        id: export_review_skeleton_segment
        properties:
          status:
            description: |
              Percentage of nodes in this segment reviewed by the request user
            type: number
            format: double
            required: true
          id:
            description: |
              Index of this segment in the list (order by descending segment
              node count)
            type: integer
            required: true
          nr_nodes:
            description: Number of nodes in this segment
            type: integer
            required: true
          sequence:
            description: Detail for nodes in this segment
            type: array
            items:
              type: export_review_skeleton_segment_node
            required: true
      export_review_skeleton_segment_node:
        id: export_review_skeleton_segment_node
        properties:
          id:
            description: ID of this treenode
            type: integer
            required: true
          x:
            type: double
            required: true
          y:
            type: double
            required: true
          z:
            type: double
            required: true
          rids:
            type: array
            items:
              type: export_review_skeleton_segment_node_review
            required: true
          sup:
            type: array
            items:
              type: export_review_skeleton_segment_node_sup
            required: true
      export_review_skeleton_segment_node_review:
        id: export_review_skeleton_segment_node_review
        properties:
        - description: Reviewer ID
          type: integer
          required: true
        - description: Review timestamp
          type: string
          format: date-time
          required: true
      export_review_skeleton_segment_node_sup:
        id: export_review_skeleton_segment_node_sup
        properties:
        - description: |
            Stack orientation to determine which axis is the coordinate of the
            plane where virtual nodes are suppressed. 0 for z, 1 for y, 2 for x.
          required: true
          type: integer
        - description: |
            Coordinate along the edge from this node to its parent where
            virtual nodes are suppressed.
          required: true
          type: number
          format: double
    type:
    - type: array
      items:
        type: export_review_skeleton_segment
      required: true
    """
    try:
        subarbor_node_id:Optional[int] = int(request.POST.get('subarbor_node_id', ''))
    except ValueError:
        subarbor_node_id = None

    segments = _export_review_skeleton(project_id, skeleton_id, subarbor_node_id)
    return JsonResponse(segments, safe=False)

@requires_user_role(UserRole.Browse)
def skeleton_connectors_by_partner(request:HttpRequest, project_id) -> JsonResponse:
    """ Return a dict of requested skeleton vs relation vs partner skeleton vs list of connectors.
    Connectors lacking a skeleton partner will of course not be included. """
    skeleton_ids = set(int(v) for k,v in request.POST.items() if k.startswith('skids['))

    if not skeleton_ids:
        return JsonResponse({})

    cursor = connection.cursor()

    relations = get_relation_to_id_map(project_id, ('presynaptic_to', 'postsynaptic_to'), cursor)
    pre = relations['presynaptic_to']
    post = relations['postsynaptic_to']

    cursor.execute('''
    SELECT tc1.skeleton_id, tc1.relation_id,
           tc2.skeleton_id, tc1.connector_id
    FROM treenode_connector tc1,
         treenode_connector tc2
    WHERE tc1.skeleton_id IN (%s)
      AND tc1.connector_id = tc2.connector_id
      AND tc1.skeleton_id != tc2.skeleton_id
      AND tc1.relation_id != tc2.relation_id
      AND (tc1.relation_id = %s OR tc1.relation_id = %s)
      AND (tc2.relation_id = %s OR tc2.relation_id = %s)
    ''' % (','.join(map(str, skeleton_ids)), pre, post, pre, post))

    # Dict of skeleton vs relation vs skeleton vs list of connectors
    partners:DefaultDict = defaultdict(partial(defaultdict, partial(defaultdict, list)))

    for row in cursor.fetchall():
        relation_name = 'presynaptic_to' if row[1] == pre else 'postsynaptic_to'
        partners[row[0]][relation_name][row[2]].append(row[3])

    return JsonResponse(partners)


@requires_user_role(UserRole.Browse)
def export_skeleton_reviews(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:
    """ Return a map of treenode ID vs list of reviewer IDs,
    without including any unreviewed treenode. """
    m:DefaultDict[Any, List] = defaultdict(list)
    for row in Review.objects.filter(skeleton_id=int(skeleton_id)).values_list('treenode_id', 'reviewer_id', 'review_time').iterator():
        m[row[0]].append(row[1:3])

    return JsonResponse(m, safe=False, json_dumps_params={
        'separators': (',', ':')
    })

@requires_user_role(UserRole.Browse)
def partners_by_connector(request:HttpRequest, project_id=None) -> JsonResponse:
    """ Return a list of skeleton IDs related to the given list of connector IDs of the given skeleton ID.
    Will optionally filter for only presynaptic (relation=0) or only postsynaptic (relation=1). """
    skid = request.POST.get('skid', None)
    if not skid:
        raise Exception("Need a reference skeleton ID!")
    skid = int(skid)
    connectors = tuple(int(v) for k,v in request.POST.items() if k.startswith('connectors['))
    rel_type = int(request.POST.get("relation", 0))
    size_mode = int(request.POST.get("size_mode", 0))

    query = '''
SELECT DISTINCT tc2.skeleton_id
FROM treenode_connector tc1,
     treenode_connector tc2
WHERE tc1.project_id = %s
  AND tc1.skeleton_id = %s
  AND tc1.connector_id = tc2.connector_id
  AND tc1.skeleton_id != tc2.skeleton_id
  AND tc1.relation_id != tc2.relation_id
  AND tc1.connector_id IN (%s)
''' % (project_id, skid, ",".join(str(x) for x in connectors))

    # Constrain the relation of the second part
    if 0 == rel_type or 1 == rel_type:
        query += "AND tc2.relation_id = (SELECT id FROM relation WHERE project_id = %s AND relation_name = '%s')" % (project_id, 'presynaptic_to' if 1 == rel_type else 'postsynaptic_to')

    cursor = connection.cursor()
    cursor.execute(query)

    if 0 == size_mode or 1 == size_mode:
        # Filter by size: only those with more than one treenode or with exactly one
        cursor.execute('''
SELECT skeleton_id
FROM treenode
WHERE skeleton_id IN (%s)
GROUP BY skeleton_id
HAVING count(*) %s 1
''' % (",".join(str(row[0]) for row in cursor.fetchall()), ">" if 0 == size_mode else "="))

    return JsonResponse(tuple(row[0] for row in cursor.fetchall()), safe=False)


@requires_user_role(UserRole.Browse)
def connector_polyadicity(request:HttpRequest, project_id=None) -> JsonResponse:
    """Return a mapping of skeleton IDs to result objects, one per skeleton. The
    result object maps connector IDs to relations, which in turn map to
    connector nodes this skeleton is linked to with the respective relation.
    Each connector in turn is assigned a single number, representing the number
    of partner nodes for this connector.
    """
    skeleton_ids = get_request_list(request.POST, 'skeleton_ids', [], map_fn=int)
    if not skeleton_ids:
        raise Exception("Need at least one reference skeleton ID!")
    connector_ids = get_request_list(request.POST, 'connector_ids', [],
            map_fn=int)
    self_relation_name = request.POST.get("self_relation_name")
    partner_relation_name = request.POST.get("partner_relation_name")

    extra_conditions = []
    if self_relation_name:
        extra_conditions.append('''
            tc1.relation_id = (
                SELECT id
                FROM relation
                WHERE project_id = %(project_id)s
                    AND relation_name = '%(self_relation_name)s
            )
        ''')
    if partner_relation_name:
        extra_conditions.append('''
            tc2.relation_id = (
                SELECT id
                FROM relation
                WHERE project_id = %(project_id)s
                    AND relation_name = '%(partner_relation_name)s
            )
        ''')

    if connector_ids:
        extra_conditions.append('''
            tc1.connector_id = ANY(%(connector_ids)s::bigint[])
        ''')

    cursor = connection.cursor()
    cursor.execute('''
        SELECT skeleton_id, relation_name, connector_id, polyadicity
        FROM (
            SELECT tc1.skeleton_id, tc1.relation_id, tc1.connector_id,
                COUNT(*) AS polyadicity
            FROM treenode_connector tc1
            JOIN treenode_connector tc2
                ON tc2.connector_id = tc1.connector_id
            JOIN UNNEST(%(skeleton_ids)s) skeleton(id)
                ON skeleton.id = tc1.skeleton_id
            WHERE tc1.project_id = %(project_id)s
              AND tc1.id != tc2.id
              {extra_conditions}
            GROUP BY tc1.skeleton_id, tc1.relation_id, tc1.connector_id
        ) sub
        JOIN relation r
            ON r.id = relation_id
    '''.format(extra_conditions='AND' + ' AND '.join(extra_conditions) if extra_conditions else '',), {
        'project_id': project_id,
        'skeleton_ids': skeleton_ids,
        'self_relation_name': self_relation_name,
        'partner_relation_name': partner_relation_name,
        'connector_ids': connector_ids,
    })

    # Skeleton IDs vs. pre relation names vs. connector IDs vs. polyadicity.
    skeleton_map:DefaultDict = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))

    for row in cursor.fetchall():
        relation_map = skeleton_map[row[0]]
        connector_map = relation_map[row[1]]
        connector_map[row[2]] = row[3]

    return JsonResponse(skeleton_map)


@api_view(['GET'])
@requires_user_role(UserRole.Browse)
def neuroglancer_skeleton(request:HttpRequest, project_id=None, skeleton_id=None) -> JsonResponse:
    """Export a morphology-only skeleton in neuroglancer's binary format.
    """
    cursor = connection.cursor()
    cursor.execute("""
        SELECT id, parent_id, location_x, location_y, location_z
        FROM treenode
        WHERE project_id = %s AND skeleton_id = %s
    """, (project_id, skeleton_id))

    rows = cursor.fetchall()

    num_vertices = cursor.rowcount
    id_map = {row[0]: i for i, row in enumerate(rows)}

    vertices = [row[2:] for row in rows]
    edges = [[i, id_map[row[1]]] for i, row in enumerate(rows) if row[1] is not None]

    total_size = (16 + 12*num_vertices + 8*(num_vertices - 1))
    buff = array.array('c', b'\x00'*total_size)

    struct.pack_into('3I', buff, 0, num_vertices, 0, num_vertices - 1)
    offset = 16
    for v in vertices:
        struct.pack_into('3f', buff, offset, *v)
        offset += 12
    for e in edges:
        struct.pack_into('2I', buff, offset, *e)
        offset += 8

    return JsonResponse(buff, safe=False)

@api_view(['GET'])
@requires_user_role(UserRole.Browse)
def treenode_overview(request:HttpRequest, project_id=None, skeleton_id=None) -> HttpResponse:
    """Get information on a skeleton's treenodes, reviews and labels.
    ---
    parameters:
    - name: project_id
      description: The project to operate in
      required: true
      type: integer
      paramType: path
    - name: skeleton_id
      description: The skeleton to get information on
      required: true
      type: integer
      paramType: path
    """
    project_id = int(project_id)
    skeleton_id = int(skeleton_id)

    cursor = connection.cursor()
    cursor.execute('''
        SELECT id, parent_id, confidence,
               location_x, location_y, location_z,
               radius, user_id, floor(date_part('epoch', edition_time))
        FROM treenode
        WHERE project_id = %(project_id)s
          AND skeleton_id = %(skeleton_id)s
    ''', {
        'project_id': project_id,
        'skeleton_id': skeleton_id,
    })

    treenodes = tuple(cursor.fetchall())

    cursor.execute('''
        SELECT treenode_id, reviewer_id
        FROM review
        WHERE project_id = %(project_id)s
          AND skeleton_id = %(skeleton_id)s
    ''', {
        'project_id': project_id,
        'skeleton_id': skeleton_id,
    })

    reviews = tuple(cursor.fetchall())

    cursor.execute('''
        SELECT id
        FROM relation
        WHERE project_id = %(project_id)s
          AND relation_name = 'labeled_as'
    ''', {
        'project_id': project_id,
    })

    labeled_as = cursor.fetchone()[0]

    cursor.execute('''
        SELECT t.id, ci.name
        FROM treenode t, treenode_class_instance tci, class_instance ci
        WHERE t.project_id = %(project_id)s
          AND t.skeleton_id = %(skeleton_id)s
          AND tci.treenode_id = t.id
          AND tci.relation_id = %(labeled_as)s
          AND tci.class_instance_id = ci.id
    ''', {
        'project_id': project_id,
        'skeleton_id': skeleton_id,
        'labeled_as': labeled_as,
    })

    tags = tuple(cursor.fetchall())

    return HttpResponse(json.dumps([treenodes, reviews, tags], separators=(',', ':')))
