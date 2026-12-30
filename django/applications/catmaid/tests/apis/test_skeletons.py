# -*- coding: utf-8 -*-

from io import StringIO
import json
import platform
import re
from typing import Any, Dict
from unittest import skipIf
from urllib.parse import urlencode

from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from guardian.shortcuts import assign_perm

from catmaid.control.annotation import _annotate_entities, annotations_for_skeleton
from catmaid.control.skeleton import _get_neuronname_from_skeletonid
from catmaid.models import (
    ClassInstance, ClassInstanceClassInstance, Log, Relation, Review, TreenodeConnector,
    ReviewerWhitelist, Treenode, User, ClientDatastore, ClientData,
    TreenodeClassInstance
)

from .common import CatmaidApiTestCase, CatmaidApiTransactionTestCase

# Some skeleton back-end functionality is not available if PyPy is used. This
# variable is used to skip the respective tests (which otherwise would fail).
run_with_pypy = platform.python_implementation() == 'PyPy'

def get_last_concept_id():
    cursor = connection.cursor()
    cursor.execute("""
        SELECT last_value FROM concept_id_seq;
    """)
    return cursor.fetchone()[0]

class SkeletonsApiTests(CatmaidApiTestCase):
    def compare_swc_data(self, s1, s2):
        def swc_string_to_sorted_matrix(s):
            m = [re.split(r"\s+", x) for x in s.splitlines() if not re.search(r"^\s*(#|$)", x)]
            return sorted(m, key=lambda x: x[0])

        m1 = swc_string_to_sorted_matrix(s1)
        m2 = swc_string_to_sorted_matrix(s2)
        self.assertEqual(len(m1), len(m2))

        fields = ['id', 'type', 'x', 'y', 'z', 'radius', 'parent']
        d = dict((x, i) for (i, x) in enumerate(fields))

        for i, e1 in enumerate(m1):
            e2 = m2[i]
            for f in ('id', 'parent', 'type'):
                self.assertEqual(e1[d[f]], e2[d[f]])
            for f in ('x', 'y', 'z', 'radius'):
                self.assertAlmostEqual(float(e1[d[f]]),
                                  float(e2[d[f]]))

    def compare_eswc_data(self, s1, s2):
        def swc_string_to_sorted_matrix(s):
            m = [re.split(r"\s+", x) for x in s.splitlines() if not re.search(r'^\s*(#|$)', x)]
            return sorted(m, key=lambda x: x[0])

        m1 = swc_string_to_sorted_matrix(s1)
        m2 = swc_string_to_sorted_matrix(s2)
        self.assertEqual(len(m1), len(m2))

        fields = ['id', 'type', 'x', 'y', 'z', 'radius', 'parent', 'username',
                'creation_time', 'editor_name', 'edition_time', 'confidence']
        d = dict((x, i) for (i, x) in enumerate(fields))

        for i, e1 in enumerate(m1):
            e2 = m2[i]
            for f in ('id', 'parent', 'type', 'username', 'creation_time',
                    'editor_name', 'edition_time', 'confidence'):
                self.assertEqual(e1[d[f]], e2[d[f]])
            for f in ('x', 'y', 'z', 'radius'):
                self.assertAlmostEqual(float(e1[d[f]]),
                                  float(e2[d[f]]))



    def test_skeleton_root(self):
        self.fake_authentication()
        response = self.client.get('/%d/skeletons/%d/root' % (self.test_project_id, 235))
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response['root_id'], 237)
        self.assertAlmostEqual(parsed_response['x'], 1065)
        self.assertAlmostEqual(parsed_response['y'], 3035)
        self.assertAlmostEqual(parsed_response['z'], 0)


    def test_compact_detail_many_relation_ids(self):
        self.fake_authentication()
        # Add an attachment link (1026, attached_to) from node 285 in skeleton
        # 235 to connector 2463, which isn't covered by the relation index.
        TreenodeConnector.objects.create(project_id=self.test_project_id,
                user_id=3, relation_id=1026, treenode_id=285,
                connector_id=2463, skeleton_id=235)

        def get_links(with_relation_ids):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/compact-detail', {
                        'skeleton_ids': [235],
                        'with_connectors': True,
                        'with_relation_ids': with_relation_ids,
                    })
            self.assertStatus(response)
            parsed_response = json.loads(response.content.decode('utf-8'))
            connectors = parsed_response['skeletons']['235'][1]
            return sorted((c[0], c[1], c[2]) for c in connectors)

        # By default, connector links use the relation index and only indexed
        # relations are returned.
        self.assertEqual(get_links(False), [
            (247, 432, 0),
            (285, 356, 0),
            (415, 421, 0),
        ])

        # With relation IDs, links of all link types are returned.
        self.assertEqual(get_links(True), [
            (247, 432, 1023),
            (285, 356, 1023),
            (285, 2463, 1026),
            (415, 421, 1023),
        ])

    def test_compact_detail_partner_counts(self):
        self.fake_authentication()
        pre = Relation.objects.get(project_id=self.test_project_id,
                relation_name='presynaptic_to').id
        post = Relation.objects.get(project_id=self.test_project_id,
                relation_name='postsynaptic_to').id
        # Lower the confidence of a postsynaptic partner link of skeleton 235
        # and of one of its own links, to get different confidence bins.
        partner_link = TreenodeConnector.objects.filter(
                project_id=self.test_project_id, relation_id=post,
                connector__treenodeconnector__skeleton_id=235,
                connector__treenodeconnector__relation_id=pre).exclude(
                skeleton_id=235).order_by('id').first()
        partner_link.confidence = 3
        partner_link.save()
        own_link = TreenodeConnector.objects.filter(
                skeleton_id=235, relation_id=pre).order_by('id').first()
        own_link.confidence = 2
        own_link.save()

        def get_connectors(**params):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/compact-detail', dict({
                        'skeleton_ids': [235],
                        'with_connectors': True,
                        'with_relation_ids': True,
                    }, **params))
            self.assertStatus(response)
            parsed_response = json.loads(response.content.decode('utf-8'))
            return parsed_response['skeletons']['235'][1]

        # Without the new flags, rows keep their six columns
        plain = get_connectors()
        self.assertTrue(all(len(row) == 6 for row in plain))

        rows = get_connectors(with_link_confidence=True, with_partner_counts=True)
        self.assertEqual(len(rows), len(plain))
        partner_relations = {pre: post, post: pre}
        for row in rows:
            self.assertEqual(len(row), 8)
            link = TreenodeConnector.objects.get(skeleton_id=235,
                    treenode_id=row[0], connector_id=row[1], relation_id=row[2])
            self.assertEqual(row[6], link.confidence)
            expected_counts = [0] * 5
            for partner in TreenodeConnector.objects.filter(
                    connector_id=link.connector_id,
                    relation_id=partner_relations[link.relation_id]).exclude(id=link.id):
                expected_counts[partner.confidence - 1] += 1
            self.assertEqual(row[7], expected_counts)

        # The test data should cover partners with different confidences
        all_counts = [row[7] for row in rows]
        self.assertTrue(any(counts[2] > 0 for counts in all_counts))
        self.assertTrue(any(counts[4] > 0 for counts in all_counts))
        self.assertIn(2, [row[6] for row in rows])

        # The user ID comes before the confidence
        rows_with_users = get_connectors(with_link_confidence=True,
                with_user_info=True)
        self.assertTrue(all(len(row) == 8 for row in rows_with_users))
        self.assertEqual(sorted(row[7] for row in rows_with_users),
                sorted(row[6] for row in rows))

        # Not available with history data
        response = self.client.post(
                f'/{self.test_project_id}/skeletons/compact-detail', {
                    'skeleton_ids': [235],
                    'with_connectors': True,
                    'with_history': True,
                    'with_partner_counts': True,
                })
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertIn('error', parsed_response)

    def test_compact_detail_linked_nodes_only(self):
        self.fake_authentication()
        # Gap junction links (1025, gapjunction_with) are their own partner
        # relation: two links of different skeletons and confidences at
        # connector 432, plus an attachment link without partner relation.
        for treenode_id, confidence in ((367, 4), (2374, 2)):
            treenode = Treenode.objects.get(id=treenode_id)
            TreenodeConnector.objects.create(project_id=self.test_project_id,
                    user_id=3, relation_id=1025, treenode_id=treenode_id,
                    connector_id=432, skeleton_id=treenode.skeleton_id,
                    confidence=confidence)
        TreenodeConnector.objects.create(project_id=self.test_project_id,
                user_id=3, relation_id=1026, treenode_id=285,
                connector_id=2463, skeleton_id=235)
        skeleton_ids = sorted(set(Treenode.objects.filter(
                project_id=self.test_project_id).values_list('skeleton_id', flat=True)))
        linked_skeleton_ids = set(TreenodeConnector.objects.filter(
                project_id=self.test_project_id).values_list('skeleton_id', flat=True))
        unlinked_skeleton_ids = [s for s in skeleton_ids if s not in linked_skeleton_ids]
        self.assertTrue(unlinked_skeleton_ids)

        def get_skeletons(**params):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/compact-detail', dict({
                        'skeleton_ids': skeleton_ids,
                        'with_connectors': True,
                    }, **params))
            self.assertStatus(response)
            return json.loads(response.content.decode('utf-8'))['skeletons']

        for flags in ({'with_relation_ids': True, 'with_link_confidence': True,
                       'with_partner_counts': True, 'with_user_info': True},
                      {'with_edition_times': True, 'ordered': True}):
            full = get_skeletons(**flags)
            reduced = get_skeletons(with_linked_nodes_only=True, **flags)
            self.assertEqual(sorted(reduced.keys()), sorted(full.keys()))
            for skeleton_id, (nodes, connectors, tags, reviews, annotations) in full.items():
                reduced_nodes, reduced_connectors = reduced[skeleton_id][:2]
                # Links are the same, nodes only the root and linked ones
                self.assertEqual(sorted(reduced_connectors), sorted(connectors))
                linked = set(row[0] for row in connectors)
                expected_nodes = [row for row in nodes if row[1] is None or row[0] in linked]
                self.assertEqual(sorted(reduced_nodes, key=lambda r: r[0]),
                        sorted(expected_nodes, key=lambda r: r[0]))
                self.assertEqual(reduced[skeleton_id][2:], [{}, [], []])
                if flags.get('ordered'):
                    self.assertEqual(reduced_nodes, sorted(reduced_nodes, key=lambda r: r[0]))
            # Skeletons without links get only their root
            for skeleton_id in unlinked_skeleton_ids:
                self.assertEqual(len(reduced[str(skeleton_id)][0]), 1)
                self.assertIsNone(reduced[str(skeleton_id)][0][0][1])

        # The test data covers gap junction partner counts, which exclude the
        # link itself
        gap_junction_rows = [row for skeleton in get_skeletons(with_linked_nodes_only=True,
                with_relation_ids=True, with_link_confidence=True,
                with_partner_counts=True).values() for row in skeleton[1] if row[2] == 1025]
        self.assertEqual(sorted((row[6], row[7]) for row in gap_junction_rows),
                [(2, [0, 0, 0, 1, 0]), (4, [0, 1, 0, 0, 0])])

        # Not available with history data, tags, reviews or annotations
        for flag in ('with_history', 'with_tags', 'with_reviews', 'with_annotations'):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/compact-detail', {
                        'skeleton_ids': [235],
                        'with_linked_nodes_only': True,
                        flag: True,
                    })
            parsed_response = json.loads(response.content.decode('utf-8'))
            self.assertIn('error', parsed_response)

        # Unknown skeletons give an error
        response = self.client.post(
                f'/{self.test_project_id}/skeletons/compact-detail', {
                    'skeleton_ids': [235, 999999],
                    'with_linked_nodes_only': True,
                })
        self.assertEqual(response.status_code, 404)

    def test_compact_detail_split_nodes(self):
        self.fake_authentication()
        skeleton_ids = sorted(set(Treenode.objects.filter(
                project_id=self.test_project_id).values_list('skeleton_id', flat=True)))
        # One skeleton isn't requested, to check that its split nodes are ignored
        foreign_skeleton_id = next(s for s in reversed(skeleton_ids) if s != 235
                and Treenode.objects.filter(skeleton_id=s).count() > 1)
        requested_skeleton_ids = [s for s in skeleton_ids if s != foreign_skeleton_id]

        def get_result(**params):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/compact-detail', dict({
                        'skeleton_ids': requested_skeleton_ids,
                        'with_connectors': True,
                    }, **params))
            self.assertStatus(response)
            return json.loads(response.content.decode('utf-8'))

        full = get_result()['skeletons']
        nodes = full['235'][0]
        parents = {row[0]: row[1] for row in nodes}
        linked = set(row[0] for row in full['235'][1])
        children:Dict[int, list] = {}
        for node_id, parent_id in parents.items():
            children.setdefault(parent_id, []).append(node_id)

        def get_unlinked_inner_children(node_id):
            return sorted(n for n in children.get(node_id, [])
                    if n not in linked and children.get(n))

        # An unlinked split node with an unlinked split child, which has
        # children itself, and a linked split node
        unlinked_split = next(n for n in sorted(parents) if parents[n] is not None
                and n not in linked and get_unlinked_inner_children(n))
        nested_split = get_unlinked_inner_children(unlinked_split)[0]
        linked_split = next(n for n in sorted(linked) if parents[n] is not None)
        foreign_split = Treenode.objects.filter(skeleton_id=foreign_skeleton_id) \
                .exclude(parent_id=None).values_list('id', flat=True).first()
        missing_split = 999999
        self.assertFalse(Treenode.objects.filter(id=missing_split).exists())
        split_node_ids = [unlinked_split, nested_split, linked_split, foreign_split,
                missing_split]

        for flags in ({}, {'ordered': True, 'with_edition_times': True}):
            result = get_result(with_linked_nodes_only=True,
                    split_node_ids=split_node_ids, **flags)
            reduced = result['skeletons']
            reduced_nodes = reduced['235'][0]
            reduced_ids = set(row[0] for row in reduced_nodes)
            # Split nodes are returned with the root and the linked nodes
            expected_ids = set(n for n in parents if parents[n] is None or n in linked) | \
                    {unlinked_split, nested_split, linked_split}
            self.assertEqual(reduced_ids, expected_ids)
            full_nodes = get_result(**flags)['skeletons']['235'][0]
            self.assertEqual(sorted(reduced_nodes, key=lambda r: r[0]),
                    sorted((row for row in full_nodes if row[0] in expected_ids), key=lambda r: r[0]))
            # The nearest returned ancestor of each returned node
            expected_parents = []
            for node_id in expected_ids:
                parent_id = parents[node_id]
                while parent_id is not None and parent_id not in expected_ids:
                    parent_id = parents[parent_id]
                expected_parents.append([node_id, parent_id])
            self.assertEqual(list(result['reduced_parents'].keys()), ['235'])
            self.assertEqual(sorted(result['reduced_parents']['235']), sorted(expected_parents))
            self.assertIn([nested_split, unlinked_split], result['reduced_parents']['235'])
            # Other skeletons are the same as without split nodes
            unsplit = get_result(with_linked_nodes_only=True, **flags)['skeletons']
            for skeleton_id in reduced:
                if skeleton_id != '235':
                    self.assertEqual(reduced[skeleton_id], unsplit[skeleton_id])
            self.assertNotIn(str(foreign_skeleton_id), reduced)

        # Without split nodes in the requested skeletons, reduced parents are
        # empty. Without split node IDs, they are missing.
        self.assertEqual(get_result(with_linked_nodes_only=True,
                split_node_ids=[missing_split])['reduced_parents'], {})
        self.assertNotIn('reduced_parents', get_result(with_linked_nodes_only=True))

        # Split nodes need linked nodes only
        response = self.client.post(
                f'/{self.test_project_id}/skeletons/compact-detail', {
                    'skeleton_ids': [235],
                    'split_node_ids': [unlinked_split],
                })
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertIn('error', parsed_response)


    def test_import_skeleton_with_64_bit_ids(self):
        self.fake_authentication()
        assign_perm('can_import', self.test_user, self.test_project)

        orig_skeleton_id = 235
        response = self.client.get('/%d/skeleton/%d/swc' % (self.test_project_id, orig_skeleton_id))
        self.assertEqual(response.status_code, 200)
        orig_swc_string = response.content.decode('utf-8')

        # Test importing a neuron with an ID larger than 32 bit
        large_skeleton_id = 2**32 + 1
        large_neuron_id = 2**50
        swc_file = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {
                    'file.swc': swc_file,
                    'name': 'test2',
                    'skeleton_id': large_skeleton_id,
                    'neuron_id': large_neuron_id,
                    'auto_id': False
                })

        self.assertEqual(response.status_code, 200)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertTrue('error' not in parsed_response)
        self.assertEqual(parsed_response['skeleton_id'], large_skeleton_id)
        self.assertEqual(parsed_response['neuron_id'], large_neuron_id)


    def test_skeleton_contributor_statistics(self):
        self.fake_authentication()

        response = self.client.post(
            '/%d/skeleton/contributor_statistics_multiple' % (self.test_project_id,),
            {'skids[0]': 235})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_response = {
                "pre_contributors": {"3": 3},
                "multiuser_review_minutes": 0,
                "node_contributors": {"3": 28},
                "construction_minutes": 1,
                "n_nodes": 28,
                "min_review_minutes": 0,
                "n_pre": 3,
                "post_contributors": {},
                "n_post": 0,
                "review_contributors": {}}
        self.assertEqual(parsed_response, expected_response)

        response = self.client.post(
            '/%d/skeleton/%d/contributor_statistics' % (self.test_project_id, 235))
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, expected_response)

        response = self.client.post(
            '/%d/skeleton/contributor_statistics_multiple' % (self.test_project_id,),
            {'skids[0]': 235, 'skids[1]': 361})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_response = {
                "pre_contributors": {"3": 3},
                "multiuser_review_minutes": 0,
                "node_contributors": {"3": 37},
                "construction_minutes": 1,
                "n_nodes": 37,
                "min_review_minutes": 0,
                "n_pre": 3,
                "post_contributors": {"3": 1},
                "n_post": 1,
                "review_contributors": {}}
        self.assertEqual(parsed_response, expected_response)


    def test_skeleton_node_count(self):
        self.fake_authentication()

        skeleton_id = 235
        response = self.client.post(
            '/%d/skeleton/%s/node_count' % (self.test_project_id, skeleton_id))
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_response = {
                "count": 28,
                "skeleton_id": skeleton_id}
        self.assertEqual(parsed_response, expected_response)

        response = self.client.post(
            '/%d/skeleton/node/%s/node_count' % (self.test_project_id, 253))
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, expected_response)


    def test_split_skeleton(self):
        self.fake_authentication()

        # Test simple split of 3-node skeleton at middle node.
        old_skeleton_id = 2388
        response = self.client.post(
            '/%d/skeleton/split' % (self.test_project_id,),
            {'treenode_id': 2394, 'upstream_annotation_map': '{}', 'downstream_annotation_map': '{}'})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        new_skeleton_id = parsed_response['new_skeleton_id']

        self.assertTreenodeHasProperties(2392, None, old_skeleton_id)
        self.assertTreenodeHasProperties(2394, None, new_skeleton_id)
        self.assertTreenodeHasProperties(2396, 2394, new_skeleton_id)

        # Test error is returned when trying to split root node.
        response = self.client.post(
            '/%d/skeleton/split' % (self.test_project_id,),
            {'treenode_id': 237, 'upstream_annotation_map': '{}', 'downstream_annotation_map': '{}'})
        self.assertStatus(response, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertIn('error', parsed_response)
        error_message = "Can't split at the root node: it doesn't have a parent."
        self.assertEqual(error_message, parsed_response.get('error'))


    def test_split_skeleton_annotations(self):
        self.fake_authentication()

        # Annotate skeleton with three test annotations.
        old_skeleton_id = 2388
        response = self.client.post(
            '/%d/annotations/add' % (self.test_project_id,),
            {'annotations[0]': 'A',
             'annotations[1]': 'B',
             'annotations[2]': 'C',
             'skeleton_ids[0]': old_skeleton_id})
        self.assertStatus(response)

        # Expect an error if some annotations are not assigned.
        response = self.client.post(
            '/%d/skeleton/split' % (self.test_project_id,),
            {'treenode_id': 2394,
             'upstream_annotation_map':   json.dumps({'A': self.test_user_id}),
             'downstream_annotation_map': json.dumps({'C': self.test_user_id})})
        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = "Annotation distribution is not valid for splitting. " \
                          "One part has to keep the whole set of annotations!"
        self.assertEqual(expected_result, parsed_response['error'])

        # Expect an error if all annotations are assigned, but neither part has
        # all.
        response = self.client.post(
            '/%d/skeleton/split' % (self.test_project_id,),
            {'treenode_id': 2394,
             'upstream_annotation_map':   json.dumps({'A': self.test_user_id, 'B': self.test_user_id}),
             'downstream_annotation_map': json.dumps({'C': self.test_user_id, 'B': self.test_user_id})})
        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = "Annotation distribution is not valid for splitting. " \
                          "One part has to keep the whole set of annotations!"
        self.assertEqual(expected_result, parsed_response['error'])

        # Test correct assignment of annotations in normal case, including
        # removal of annotation from skeleton retaining original ID.
        response = self.client.post(
            '/%d/skeleton/split' % (self.test_project_id,),
            {'treenode_id': 2394,
             'upstream_annotation_map':   json.dumps({'A': self.test_user_id, 'B': self.test_user_id}),
             'downstream_annotation_map': json.dumps({'A': self.test_user_id, 'B': self.test_user_id, 'C': self.test_user_id})})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        new_skeleton_id = parsed_response['new_skeleton_id']

        response = self.client.post(
            '/%d/skeleton/annotationlist' % (self.test_project_id,),
            {'skeleton_ids[0]': old_skeleton_id,
             'skeleton_ids[1]': new_skeleton_id})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        old_skeleton_annotations = set([parsed_response['annotations'][str(aid['id'])] for aid in parsed_response['skeletons'][str(old_skeleton_id)]['annotations']])
        new_skeleton_annotations = set([parsed_response['annotations'][str(aid['id'])] for aid in parsed_response['skeletons'][str(new_skeleton_id)]['annotations']])
        self.assertEqual(old_skeleton_annotations, set(['A', 'B']))
        self.assertEqual(new_skeleton_annotations, set(['A', 'B', 'C']))


    def test_skeleton_connectivity(self):
        self.fake_authentication()

        # Test a simple request like that from the connectivity widget.
        response = self.client.post(
            '/%d/skeletons/connectivity' % (self.test_project_id,),
            {'source_skeleton_ids[0]': 235,
             'source_skeleton_ids[1]': 373,
             'boolean_op': 'OR',
             'link_types': ['incoming', 'outgoing', 'gapjunction', 'attachment']})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
            "outgoing_reviewers": [],
            "outgoing": {"361": {"skids": {"235": [0, 0, 0, 0, 1]}, "num_nodes": 9},
                         "373": {"skids": {"235": [0, 0, 0, 0, 2]}, "num_nodes": 5}},
            "incoming": {"235": {"skids": {"373": [0, 0, 0, 0, 2]}, "num_nodes": 28}},
            "incoming_reviewers": [],
            "gapjunction": {},
            "gapjunction_reviewers": [],
            "attachment": {},
            "attachment_reviewers": []}
        self.assertEqual(expected_result, parsed_response)

        # Test for conjunctive connectivity.
        response = self.client.post(
            '/%d/skeletons/connectivity' % (self.test_project_id,),
            {'source_skeleton_ids[0]': 235,
             'source_skeleton_ids[1]': 373,
             'boolean_op': 'AND',
             'link_types': ['incoming', 'outgoing', 'gapjunction', 'attachment']})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
            "outgoing_reviewers": [],
            "outgoing": {},
            "incoming": {},
            "incoming_reviewers": [],
            "gapjunction": {},
            "gapjunction_reviewers": [],
            "attachment": {},
            "attachment_reviewers": []}
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_open_leaves(self):
        skeleton_id = 235

        self.fake_authentication()
        url = '/%d/skeletons/%d/open-leaves' % (self.test_project_id, skeleton_id,)

        # Return untagged root
        response = self.client.post(url, {'treenode_id': 243})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        distsort = lambda end: end[2]
        parsed_response.sort(key=distsort)
        expected_result = \
                [[237, [1065.0, 3035.0, 0.0],  4, u'2011-09-27T07:49:15.802Z'],
                 [261, [2820.0, 1345.0, 0.0], 10, u'2011-09-27T07:49:25.549Z'],
                 [277, [6090.0, 1550.0, 0.0], 13, u'2011-09-27T07:49:33.770Z'],
                 [417, [4990.0, 4200.0, 0.0], 16, u'2011-10-07T07:02:15.176Z']]
        self.assertEqual(parsed_response, expected_result)

        # Tag soma and try again
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, 237),
                {'tags': 'soma', 'delete_existing': 'false'})
        self.assertStatus(response)
        response = self.client.post(url, {'treenode_id': 243})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        parsed_response.sort(key=distsort)
        expected_result.pop(0)
        self.assertEqual(parsed_response, expected_result)

        # Tag branch and try again, should be shortest path (277) not nearest (417)
        # Also check tag case insensitivity.
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, 261),
                {'tags': 'End', 'delete_existing': 'false'})
        self.assertStatus(response)
        response = self.client.post(url, {'treenode_id': 243})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        parsed_response.sort(key=distsort)
        expected_result.pop(0)
        self.assertEqual(parsed_response, expected_result)

        # Check that an arbitrary tag containing 'end' is still considered open.
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, 277),
                {'tags': 'mitochondria ends', 'delete_existing': 'false'})
        self.assertStatus(response)
        response = self.client.post(url, {'treenode_id': 243})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        parsed_response.sort(key=distsort)
        self.assertEqual(parsed_response, expected_result)


    def test_skeleton_find_labels(self):
        self.fake_authentication()

        # Create labels.
        treenode_id = 387
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, treenode_id),
                {'tags': 'testlabel'})
        self.assertStatus(response)
        treenode_id = 393
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, treenode_id),
                {'tags': 'Testlabel'})
        self.assertStatus(response)
        # Label in other skeleton than should be ignored.
        treenode_id = 403
        response = self.client.post(
                '/%d/label/treenode/%d/update' % (self.test_project_id, treenode_id),
                {'tags': 'Testlabel'})
        self.assertStatus(response)

        skeleton_id = 361
        treenode_id = 367
        response = self.client.post(
                '/%d/skeletons/%d/find-labels' % (self.test_project_id, skeleton_id),
                {'treenode_id': treenode_id,
                 'label_regex': '[Tt]estlabel'})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [[393, [6910.0, 990.0, 0.0], 3, ["Testlabel"]],
                           [387, [9030.0, 1480.0, 0.0], 4, ["testlabel"]]]
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_within_spatial_distance(self):
        self.fake_authentication()

        treenode_id = 2419
        response = self.client.post(
                '/%d/skeletons/within-spatial-distance' % (self.test_project_id,),
                {'treenode_id': treenode_id, 'distance': 2000, 'size_mode': 0})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [2468, 2388, 235, 2411, 2364]
        self.assertCountEqual(expected_result, parsed_response['skeletons'])

        response = self.client.post(
                '/%d/skeletons/within-spatial-distance' % (self.test_project_id,),
                {'treenode_id': treenode_id, 'distance': 2000, 'size_mode': 1})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [2462, 2433, 373]
        self.assertCountEqual(expected_result, parsed_response['skeletons'])


    def test_skeleton_permissions(self):
        skeleton_id = 235

        self.fake_authentication()
        response = self.client.post(
            '/%d/skeleton/%d/permissions' % (self.test_project_id, skeleton_id,))
        expected_result = {'can_edit': True}
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, expected_result)

        self.fake_authentication('test1', 'test', True)
        response = self.client.post(
            '/%d/annotations/add' % (self.test_project_id,),
            {'annotations[0]': 'locked', 'skeleton_ids[0]': skeleton_id})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        lock_annotation_id = parsed_response['annotations'][0]['id']
        skeleton_entity_id = parsed_response['annotations'][0]['entities'][0]

        self.fake_authentication()
        response = self.client.post(
            '/%d/skeleton/%d/permissions' % (self.test_project_id, skeleton_id,))
        expected_result = {'can_edit': True} # test2 has permissions for test1
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, expected_result)

        self.fake_authentication('test1', 'test', True)
        response = self.client.post(
            '/%d/annotations/%d/remove' % (self.test_project_id, lock_annotation_id,),
            {'entity_ids[0]': skeleton_entity_id})
        self.assertStatus(response)

        self.fake_authentication('test0', 'test', True)
        response = self.client.post(
            '/%d/annotations/add' % (self.test_project_id,),
            {'annotations[0]': 'locked', 'skeleton_ids[0]': skeleton_id})
        self.assertStatus(response)

        self.fake_authentication()
        response = self.client.post(
            '/%d/skeleton/%d/permissions' % (self.test_project_id, skeleton_id,))
        expected_result = {'can_edit': False} # test2 does not have permission for test0
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        self.assertEqual(parsed_response, expected_result)


    def test_skeleton_statistics(self):
        self.fake_authentication()

        skeleton_id = 235
        response = self.client.post(
                '/%d/skeleton/%s/statistics' % (self.test_project_id, skeleton_id,),)
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                'node_count': 28,
                'input_count': 0,
                'output_count': 2,
                'presynaptic_sites': 3,
                'postsynaptic_sites': 0,
                'cable_length': 11243,
                'measure_construction_time': '0 minutes 20 seconds',
                'percentage_reviewed': '0.00'}
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_ancestry(self):
        skeleton_id = 361

        self.fake_authentication()
        response = self.client.post(
                '/%d/skeleton/ancestry' % self.test_project_id,
                {'skeleton_id': skeleton_id})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [
                {"name":"downstream-B", "id":362, "class":"neuron"},
                {"name":"Isolated synaptic terminals", "id":364, "class":"group"},
                {"name":"neuropile", "id":2323, "class":"root"}]
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_ancestry_2(self):
        skeleton_id = 2364

        self.fake_authentication()
        response = self.client.post(
                '/%d/skeleton/ancestry' % self.test_project_id,
                {'skeleton_id': skeleton_id})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [
                {"name":"neuron 2365", "id":2365, "class":"neuron"},
                {"name":"Fragments", "id":4, "class":"group"},
                {"name":"neuropile", "id":2323, "class":"root"}]
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_connectivity_matrix(self):
        self.fake_authentication()

        skeleton_ids = [235, 361, 373, 2364, 2388, 2411]
        params = {}
        for i, k in enumerate(skeleton_ids):
            params['rows[%d]' % i] = k
            params['columns[%d]' % i] = k
        response = self.client.post(
                '/%d/skeleton/connectivity_matrix' % (self.test_project_id,),
                params)
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                '235': {'361': 1, '373': 2},
                '2388': {'2364': 1},
                '2411': {'2364': 1}
        }
        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_connectivity_matrix_with_locations(self):
        self.fake_authentication()

        skeleton_ids = [235, 361, 373, 2364, 2388, 2411]
        params:Dict[str, Any] = {
            'with_locations': True
        }
        for i, k in enumerate(skeleton_ids):
            params['rows[%d]' % i] = k
            params['columns[%d]' % i] = k
        response = self.client.post(
                '/%d/skeleton/connectivity_matrix' % (self.test_project_id,),
                params)
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
            "235": {
                "373": {
                    "count": 2,
                    "locations": {
                        "356": {
                            "pos": [6730.0, 2700.0, 0.0],
                            "count": 1
                        },
                        "421": {
                            "pos": [6260.0, 3990.0, 0.0],
                            "count": 1
                        }
                    }
                },
                "361": {
                    "count": 1,
                    "locations": {
                        "356": {
                            "pos": [6730.0, 2700.0, 0.0],
                            "count": 1
                        }
                    }
                }
            },
            "2388": {
                "2364": {
                    "count": 1,
                    "locations": {
                        "2400": {
                            "pos": [3400.0, 5620.0, 0.0],
                            "count": 1
                        }
                    }
                }
            },
            "2411": {
                "2364": {
                    "count": 1,
                    "locations": {
                        "2400": {
                            "pos": [3400.0, 5620.0, 0.0],
                            "count": 1
                        }
                    }
                }
            }
        }


        self.assertEqual(expected_result, parsed_response)


    def test_skeleton_list(self):
        self.fake_authentication()

        # Query all skeletons
        url = '/%d/skeletons/' % self.test_project_id
        response = self.client.get(url)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([2388, 235, 373, 2411, 1, 361, 2364, 2451,
                                     2440, 2433, 2462, 2468])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))

        # Query skeletons of user 2
        response = self.client.get(url, {'created_by': 2})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [2364] # type: ignore # mypy doesn't like this variable reuse with different types
        self.assertEqual(expected_result, parsed_response)

        # Query skeletons of user 2 on a date where no neuron was created
        response = self.client.get(url, {'created_by': 2, 'to': '19990505'})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = [] # type: ignore
        self.assertEqual(expected_result, parsed_response)

        # Query skeletons of user 3 on a date where neurons where created
        response = self.client.get(url, {'created_by': 3, 'from': '20111209', 'to': '20111210'})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([2411, 2388])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))

    @skipIf(run_with_pypy, "Synapse clustering test disabled in PyPy")
    def test_skeleton_graph(self):
        """This tests compartment graph features, among them synapse clustering.
        This is not supported with PyPy, which is why this test is skipped if
        PyPy is in use.
        """
        self.fake_authentication()

        skeleton_ids = [235, 361, 373]
        # Basic graph
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[1],
             'skeleton_ids[2]': skeleton_ids[2]})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_edges = [
                [235, 361, [0, 0, 0, 0, 1]],
                [235, 373, [0, 0, 0, 0, 2]]]
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response["edges"])

        # Confidence split
        # Change confidence that affects 1 edge from 235 to 373
        response = self.client.post('/%d/treenodes/289/confidence' % self.test_project_id,
                {'new_confidence': 3, 'state': '{"nocheck": true}'})
        self.assertStatus(response)
        # Add confidence criteria, but not one that should affect the graph.
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[1],
             'skeleton_ids[2]': skeleton_ids[2],
             'confidence_threshold': 2})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_nodes = frozenset(['235', '361', '373'])
        expected_result_edges = [
                ['235', '361', [0, 0, 0, 0, 1]],
                ['235', '373', [0, 0, 0, 0, 2]]]
        self.assertEqual(expected_result_nodes, frozenset(parsed_response['nodes']))
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response["edges"])

        # Use confidence criteria that should split edges from 235 to 373.
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[1],
             'skeleton_ids[2]': skeleton_ids[2],
             'confidence_threshold': 4})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_nodes = frozenset(['235_1', '235_2', '361', '373'])
        expected_result_edges = [
                ['235_1', '373', [0, 0, 0, 0, 1]],
                ['235_2', '373', [0, 0, 0, 0, 1]],
                ['235_2', '361', [0, 0, 0, 0, 1]]]

        self.assertEqual(expected_result_nodes, frozenset(parsed_response['nodes']))
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response['edges'])

        # Dual split
        # Again split with confidence, but also cluster the split synapses
        # together with bandwidth.
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[1],
             'skeleton_ids[2]': skeleton_ids[2],
             'expand[0]': skeleton_ids[0],
             'confidence_threshold': 4,
             'bandwidth': 2000})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_nodes = frozenset(['361', '373', '235_1', '235_2_2', '235_2_3'])
        expected_result_edges = [
                ['235_1', '373', [0, 0, 0, 0, 1]],
                ['235_2_2', '373', [0, 0, 0, 0, 1]],
                ['235_2_2', '361', [0, 0, 0, 0, 1]]]

        self.assertEqual(expected_result_nodes, frozenset(parsed_response['nodes']))
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response['edges'])

        # Should not include edges involving skeletons not in the set
        # See https://github.com/catmaid/CATMAID/issues/1249
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[1]})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_edges = [
                [235, 361, [0, 0, 0, 0, 1]]]
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response["edges"])
        # ...also with confidence splitting...
        response = self.client.post(
            '/%d/skeletons/confidence-compartment-subgraph' % self.test_project_id,
            {'skeleton_ids[0]': skeleton_ids[0],
             'skeleton_ids[1]': skeleton_ids[2],
             'confidence_threshold': 4})
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result_edges = [
                ['235_1', '373', [0, 0, 0, 0, 1]],
                ['235_2', '373', [0, 0, 0, 0, 1]]]
        # Since order is not important, check length and matches separately.
        self.assertEqual(len(expected_result_edges), len(parsed_response['edges']))
        for row in expected_result_edges:
            self.assertIn(row, parsed_response["edges"])


    def test_reroot_and_join_skeletons(self):
        self.fake_authentication()

        new_root = 2394
        link_to = 2394 # Skeleton ID: 2388
        link_from = 2415 # Skeleton ID: 2411

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()
        new_skeleton_id = get_object_or_404(Treenode, id=link_from).skeleton_id

        response = self.client.post(
                '/%d/skeleton/reroot' % self.test_project_id,
                {'treenode_id': new_root})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result:Dict[str, Any] = {
                'edition_time': '2011-12-09T08:01:48.933Z',
                'newroot': 2394,
                'skeleton_id': 2388}
        self.assertEqual(expected_result, parsed_response)

        response = self.client.post(
                '/%d/skeleton/join' % self.test_project_id, {
                    'from_id': link_from,
                    'to_id': link_to,
                    'annotation_set': '{}'})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                'message': 'success',
                'fromid': link_from,
                'result_skeleton_id': 2411,
                'deleted_skeleton_id': 2388,
                'stable_annotation_swap': False,
                'toid': link_to}
        self.assertEqual(expected_result, parsed_response)

        self.assertEqual(2 + log_count, count_logs())

        self.assertTreenodeHasProperties(2396, 2394, new_skeleton_id)
        self.assertTreenodeHasProperties(2392, 2394, new_skeleton_id)
        self.assertTreenodeHasProperties(2394, 2415, new_skeleton_id)

        self.assertEqual(0, ClassInstance.objects.filter(id=2388).count())
        self.assertEqual(0, ClassInstanceClassInstance.objects.filter(id=2390).count())

        self.assertEqual(new_skeleton_id, get_object_or_404(TreenodeConnector, id=2405).skeleton_id)


    def test_join_skeletons_with_two_stable_annotations_disabled(self):
        self.fake_authentication()

        new_root = 2394
        link_to = 2394 # Skeleton ID: 2388, Neuron ID: 2389
        link_from = 2415 # Skeleton ID: 2411, Neuron ID 2412

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()
        new_skeleton_id = get_object_or_404(Treenode, id=link_from).skeleton_id

        # Annotate both neueons as stable, we expect the join to fail then.
        _annotate_entities(self.test_project_id, [2389, 2412],
                {'stable': {'user_id': self.test_user_id}})

        cds, _ = ClientDatastore.objects.get_or_create(name='settings')
        cd, _ = ClientData.objects.get_or_create(datastore=cds,
                project_id=self.test_project_id, user=None,
                key="skeleton-annotations")

        last_component = cd.value
        for c in ['entries', 'stable_join_annotation', 'value']:
            if c not in last_component:
                new_component = {}
                last_component[c] = new_component
                last_component = new_component
            else:
                last_component = last_component[c]
        cd.value['entries']['stable_join_annotation']['value'] = ''
        cd.save()

        response = self.client.post(
                '/%d/skeleton/join' % self.test_project_id, {
                    'from_id': link_from,
                    'to_id': link_to,
                    'annotation_set': '{}'})
        parsed_response = json.loads(response.content.decode('utf-8'))

        expected_result = {
                'message': 'success',
                'fromid': link_from,
                'result_skeleton_id': 2411,
                'deleted_skeleton_id': 2388,
                'stable_annotation_swap': False,
                'toid': link_to}
        self.assertEqual(expected_result, parsed_response)

        self.assertEqual(1 + log_count, count_logs())

        self.assertTreenodeHasProperties(2396, 2394, new_skeleton_id)
        self.assertTreenodeHasProperties(2392, 2394, new_skeleton_id)
        self.assertTreenodeHasProperties(2394, 2415, new_skeleton_id)

        self.assertEqual(0, ClassInstance.objects.filter(id=2388).count())
        self.assertEqual(0, ClassInstanceClassInstance.objects.filter(id=2390).count())

        self.assertEqual(new_skeleton_id, get_object_or_404(TreenodeConnector, id=2405).skeleton_id)


    def test_join_skeletons_with_two_stable_annotations(self):
        self.fake_authentication()

        new_root = 2394
        link_to = 2394 # Skeleton ID: 2388, Neuron ID: 2389
        link_from = 2415 # Skeleton ID: 2411, Neuron ID 2412

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()
        new_skeleton_id = get_object_or_404(Treenode, id=link_from).skeleton_id

        # Annotate both neueons as stable, we expect the join to fail then.
        _annotate_entities(self.test_project_id, [2389, 2412],
                {'stable': {'user_id': self.test_user_id}})

        response = self.client.post(
                '/%d/skeleton/join' % self.test_project_id, {
                    'from_id': link_from,
                    'to_id': link_to,
                    'annotation_set': '{}'})
        self.assertStatus(response, code=400)
        parsed_response = response.content.decode('utf-8')
        self.assertIn('both are marked as stable', parsed_response)


    def test_join_skeletons_with_one_stable_annotation(self):
        self.fake_authentication()

        new_root = 2394
        link_to = 2394 # Skeleton ID: 2388, Neuron ID: 2389
        link_from = 2415 # Skeleton ID: 2411, Neuron ID 2412

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()
        new_skeleton_id = get_object_or_404(Treenode, id=link_to).skeleton_id

        # Annotate both neueons as stable, we expect the join to fail then.
        _annotate_entities(self.test_project_id, [2389],
                {'stable': {'user_id': self.test_user_id}})

        response = self.client.post(
                '/%d/skeleton/join' % self.test_project_id, {
                    'from_id': link_from,
                    'to_id': link_to,
                    'annotation_set': '{}'})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        # The result order should be different from what we specified, because
        # of the stable annotation swap.
        expected_result = {
                'message': 'success',
                'fromid': link_from,
                'result_skeleton_id': 2388,
                'deleted_skeleton_id': 2411,
                'stable_annotation_swap': True,
                'toid': link_to}
        self.assertEqual(expected_result, parsed_response)

        self.assertEqual(1 + log_count, count_logs())

        self.assertTreenodeHasProperties(2392, None, new_skeleton_id)
        self.assertTreenodeHasProperties(2394, 2392, new_skeleton_id)
        self.assertTreenodeHasProperties(2396, 2394, new_skeleton_id)

        self.assertEqual(1, ClassInstance.objects.filter(id=2388).count())
        self.assertEqual(0, ClassInstance.objects.filter(id=2411).count())
        self.assertEqual(1, ClassInstanceClassInstance.objects.filter(id=2390).count())

        self.assertEqual(new_skeleton_id, get_object_or_404(TreenodeConnector, id=2405).skeleton_id)


    def test_skeleton_connectors_by_partner(self):
        self.fake_authentication()

        response = self.client.post(
                '/%d/skeleton/connectors-by-partner' % self.test_project_id,
                {'skids[0]': 235, 'skids[1]': 373})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        [[[c.sort() for c in p.values()] for p in t.values()] for t in parsed_response.values()]
        expected_result = {
            '235': {
                'presynaptic_to': {
                    '373': [356, 421],
                    '361': [356]
                }
            },
            '373': {
                'postsynaptic_to': {
                    '235': [356, 421]
                }
            }
        }
        self.assertEqual(expected_result, parsed_response)


    def test_connector_polyadicity(self):
        self.fake_authentication()

        def get_polyadicity(**kwargs):
            response = self.client.post(
                    f'/{self.test_project_id}/skeletons/connector-polyadicity',
                    {'skeleton_ids[0]': 235, 'skeleton_ids[1]': 373, **kwargs})
            self.assertStatus(response)
            return json.loads(response.content.decode('utf-8'))

        # Skeleton 235 is presynaptic to connectors 356 and 421. Skeleton 373 is
        # postsynaptic to both of them and skeleton 361 only to connector 356.
        pre_235 = {'235': {'presynaptic_to': {'356': 2, '421': 1}}}
        post_373 = {'373': {'postsynaptic_to': {'356': 2, '421': 1}}}

        self.assertEqual({**pre_235, **post_373}, get_polyadicity())

        # Limit the relation of the passed in skeletons
        self.assertEqual(pre_235,
                get_polyadicity(self_relation_name='presynaptic_to'))
        self.assertEqual(post_373,
                get_polyadicity(self_relation_name='postsynaptic_to'))

        # Limit the relation of the partners
        self.assertEqual({'373': {'postsynaptic_to': {'356': 1, '421': 1}}},
                get_polyadicity(partner_relation_name='presynaptic_to'))

        # Limit both
        self.assertEqual({'373': {'postsynaptic_to': {'356': 1}}},
                get_polyadicity(self_relation_name='postsynaptic_to',
                        partner_relation_name='postsynaptic_to'))
        self.assertEqual({'235': {'presynaptic_to': {'356': 2}}},
                get_polyadicity(self_relation_name='presynaptic_to',
                        **{'connector_ids[0]': 356}))

        # Relations that don't exist have no links
        self.assertEqual({}, get_polyadicity(self_relation_name='unknown'))
        self.assertEqual({}, get_polyadicity(partner_relation_name="partner's"))


    def test_export_skeleton_reviews(self):
        self.fake_authentication()

        skeleton_id = 235

        def first_element(node_entry):
            return node_entry[0]

        def sort_json_nodes(node_result):
            for k,v in expected_result.items():
                v.sort(key=first_element)
                node_result[k] = v
            return node_result

        # No reviews
        url = '/%d/skeleton/%d/reviewed-nodes' % (self.test_project_id, skeleton_id)
        response = self.client.get(url)
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result:Dict[str, Any] = {}
        self.assertEqual(expected_result, parsed_response)

        review_time = "2014-03-17T18:14:34.851Z"
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=253)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=2,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=253)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=263)
        response = self.client.get(url)
        self.assertStatus(response)
        expected_result = {
                '253': [[2, review_time], [3, review_time]],
                '263': [[3, review_time]]}
        parsed_response = json.dumps(sort_json_nodes(json.loads(response.content.decode('utf-8'))))
        self.assertJSONEqual(parsed_response, expected_result)


    def test_reroot_skeleton(self):
        self.fake_authentication()

        new_root = 407

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()

        response = self.client.post(
                '/%d/skeleton/reroot' % self.test_project_id,
                {'treenode_id': new_root})
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                'edition_time': '2011-12-05T13:51:36.955Z',
                'newroot': 407,
                'skeleton_id': 373}
        self.assertEqual(expected_result, parsed_response)
        self.assertEqual(1 + log_count, count_logs())

        def assertHasParent(treenode_id, parent_id):
            treenode = get_object_or_404(Treenode, id=treenode_id)
            self.assertEqual(parent_id, treenode.parent_id)

        assertHasParent(405, 407)
        assertHasParent(377, 405)
        assertHasParent(407, None)


    def test_review_status(self):
        self.fake_authentication()

        skeleton_id = 2388

        # No reviews, single segment
        url = '/%d/skeletons/review-status' % (self.test_project_id)
        response = self.client.post(url, {'skeleton_ids[0]': skeleton_id})
        self.assertStatus(response)
        expected_result = {'2388': [3, 0]}
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Add reviews
        review_time = "2014-03-17T00:00:00Z"
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2396)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=2,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2396)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2394)
        response = self.client.post(url, {'skeleton_ids[0]': skeleton_id})
        self.assertStatus(response)
        expected_result = {'2388': [3, 2]}
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Use empty whitelist
        response = self.client.post(url,
                {'skeleton_ids[0]': skeleton_id, 'whitelist': 'true'})
        self.assertStatus(response)
        expected_result = {'2388': [3, 0]}
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Add a user to whitelist
        ReviewerWhitelist.objects.create(project_id=self.test_project_id,
                user_id=self.test_user_id, reviewer_id=2, accept_after=review_time)
        response = self.client.post(url,
                {'skeleton_ids[0]': skeleton_id, 'whitelist': 'true'})
        self.assertStatus(response)
        expected_result = {'2388': [3, 1]}
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)


    def test_export_review_skeleton(self):
        self.fake_authentication()

        skeleton_id = 2388

        # No reviews, single segment
        url = '/%d/skeletons/%d/review' % (self.test_project_id, skeleton_id)
        response = self.client.post(url)
        self.assertStatus(response)
        expected_result = [{'status': '0.00', 'id': 0, 'nr_nodes': 3, 'sequence': [
                {'y': 6550.0, 'x': 3680.0, 'z': 0.0, 'rids': [], 'sup': [], 'user_id': 3, 'id': 2396},
                {'y': 6030.0, 'x': 3110.0, 'z': 0.0, 'rids': [], 'sup': [], 'user_id': 3, 'id': 2394},
                {'y': 6080.0, 'x': 2370.0, 'z': 0.0, 'rids': [], 'sup': [], 'user_id': 3, 'id': 2392}]}]
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Add reviews
        review_time = "2014-03-17T00:00:00Z"
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2396)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=2,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2396)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2394)
        response = self.client.post(url)
        self.assertStatus(response)
        expected_result = [{'status': '66.67', 'id': 0, 'nr_nodes': 3, 'sequence': [
                {'y': 6550.0, 'x': 3680.0, 'z': 0.0, 'rids': [[3, review_time], [2, review_time]], 'sup': [], 'user_id': 3, 'id': 2396},
                {'y': 6030.0, 'x': 3110.0, 'z': 0.0, 'rids': [[3, review_time]], 'sup': [], 'user_id': 3, 'id': 2394},
                {'y': 6080.0, 'x': 2370.0, 'z': 0.0, 'rids': [], 'sup': [], 'user_id': 3, 'id': 2392}]}]
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Newer reviews of same nodes should duplicate reviewer ID
        # NOTE: this duplication does not happen in practice because
        # update_location_reviewer updates the timestamp of the existing
        # review. This is just to demonstrate what edge case behavior is.
        review_time = "2014-03-18T00:00:00Z"
        Review.objects.create(project_id=self.test_project_id, reviewer_id=2,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2396)
        Review.objects.create(project_id=self.test_project_id, reviewer_id=3,
            review_time=review_time, skeleton_id=skeleton_id, treenode_id=2394)
        response = self.client.post(url)
        expected_result[0]['sequence'][0]['rids'].append([2, review_time])
        expected_result[0]['sequence'][1]['rids'].append([3, review_time])
        self.assertStatus(response)
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)

        # Test subarbor support
        response = self.client.post(url, {'subarbor_node_id': 2394})
        self.assertStatus(response)
        expected_result[0]['status'] = '100.00'
        expected_result[0]['nr_nodes'] = 2
        del expected_result[0]['sequence'][-1]
        self.assertJSONEqual(response.content.decode('utf-8'), expected_result)


    def test_swc_file(self):
        self.fake_authentication()
        url = '/%d/skeleton/235/swc' % (self.test_project_id,)
        response = self.client.get(url)
        self.assertStatus(response)

        swc_output_for_skeleton_235 = '''
237 0 1065 3035 0 0 -1
417 0 4990 4200 0 0 415
415 0 5810 3950 0 0 289
289 0 6210 3480 0 0 285
285 0 6100 2980 0 0 283
283 0 5985 2745 0 0 281
281 0 5675 2635 0 0 279
277 0 6090 1550 0 0 275
275 0 5800 1560 0 0 273
273 0 5265 1610 0 0 271
271 0 5090 1675 0 0 269
279 0 5530 2465 0 0 267
267 0 5400 2200 0 0 265
269 0 4820 1900 0 0 265
265 0 4570 2125 0 0 263
261 0 2820 1345 0 0 259
259 0 3445 1385 0 0 257
257 0 3825 1480 0 0 255
255 0 3850 1790 0 0 253
263 0 3915 2105 0 0 253
253 0 3685 2160 0 0 251
251 0 3380 2330 0 0 249
249 0 2815 2590 0 0 247
247 0 2610 2700 0 0 245
245 0 1970 2595 0 0 243
243 0 1780 2570 0 0 241
241 0 1340 2660 0 0 239
239 0 1135 2800 0 0 237
'''
        self.compare_swc_data(response.content.decode('utf-8'), swc_output_for_skeleton_235)


    def test_swc_file_linearized(self):
        self.fake_authentication()
        url = '/%d/skeleton/235/swc' % (self.test_project_id,)
        response = self.client.get(url, {'linearize_ids': 'true'})
        self.assertStatus(response)

        swc_output_for_skeleton_235 = '''
1 0 1065 3035 0 0 -1
2 0 1135 2800 0 0 1
3 0 1340 2660 0 0 2
4 0 1780 2570 0 0 3
5 0 1970 2595 0 0 4
6 0 2610 2700 0 0 5
7 0 2815 2590 0 0 6
8 0 3380 2330 0 0 7
9 0 3685 2160 0 0 8
10 0 3850 1790 0 0 9
11 0 3915 2105 0 0 9
12 0 3825 1480 0 0 10
13 0 4570 2125 0 0 11
14 0 3445 1385 0 0 12
15 0 5400 2200 0 0 13
16 0 4820 1900 0 0 13
17 0 2820 1345 0 0 14
18 0 5530 2465 0 0 15
19 0 5090 1675 0 0 16
20 0 5675 2635 0 0 18
21 0 5265 1610 0 0 19
22 0 5985 2745 0 0 20
23 0 5800 1560 0 0 21
24 0 6100 2980 0 0 22
25 0 6090 1550 0 0 23
26 0 6210 3480 0 0 24
27 0 5810 3950 0 0 26
28 0 4990 4200 0 0 27
'''

        self.compare_swc_data(response.content.decode('utf-8'), swc_output_for_skeleton_235)


    def test_eswc_file(self):
        self.fake_authentication()
        url = '/%d/skeleton/235/eswc' % (self.test_project_id,)
        response = self.client.get(url)
        self.assertStatus(response)

        eswc_output_for_skeleton_235 = '''
237 0 1065.0 3035.0 0.0 0 -1 test2 2011-09-27T07:49:15.802000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
239 0 1135.0 2800.0 0.0 0 237 test2 2011-09-27T07:49:16.553000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
241 0 1340.0 2660.0 0.0 0 239 test2 2011-09-27T07:49:17.217000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
243 0 1780.0 2570.0 0.0 0 241 test2 2011-09-27T07:49:17.660000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
245 0 1970.0 2595.0 0.0 0 243 test2 2011-09-27T07:49:18.343000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
247 0 2610.0 2700.0 0.0 0 245 test2 2011-09-27T07:49:19.012000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
249 0 2815.0 2590.0 0.0 0 247 test2 2011-09-27T07:49:19.887000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
251 0 3380.0 2330.0 0.0 0 249 test2 2011-09-27T07:49:20.514000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
253 0 3685.0 2160.0 0.0 0 251 test2 2011-09-27T07:49:21.493000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
255 0 3850.0 1790.0 0.0 0 253 test2 2011-09-27T07:49:22.835000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
257 0 3825.0 1480.0 0.0 0 255 test2 2011-09-27T07:49:23.591000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
259 0 3445.0 1385.0 0.0 0 257 test2 2011-09-27T07:49:24.879000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
261 0 2820.0 1345.0 0.0 0 259 test2 2011-09-27T07:49:25.549000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
263 0 3915.0 2105.0 0.0 0 253 test2 2011-09-27T07:49:27.637000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
265 0 4570.0 2125.0 0.0 0 263 test2 2011-09-27T07:49:28.080000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
267 0 5400.0 2200.0 0.0 0 265 test2 2011-09-27T07:49:28.515000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
269 0 4820.0 1900.0 0.0 0 265 test2 2011-09-27T07:49:31.952000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
271 0 5090.0 1675.0 0.0 0 269 test2 2011-09-27T07:49:32.376000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
273 0 5265.0 1610.0 0.0 0 271 test2 2011-09-27T07:49:32.824000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
275 0 5800.0 1560.0 0.0 0 273 test2 2011-09-27T07:49:33.254000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
277 0 6090.0 1550.0 0.0 0 275 test2 2011-09-27T07:49:33.770000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
279 0 5530.0 2465.0 0.0 0 267 test2 2011-09-27T07:49:35.689000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
281 0 5675.0 2635.0 0.0 0 279 test2 2011-09-27T07:49:36.374000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
283 0 5985.0 2745.0 0.0 0 281 test2 2011-09-27T07:49:36.843000+00:00 test2 2011-12-15T13:51:36.955000+00:00 5
285 0 6100.0 2980.0 0.0 0 283 test2 2011-09-27T07:49:37.269000+00:00 test2 2011-12-04T13:51:36.955000+00:00 5
289 0 6210.0 3480.0 0.0 0 285 test2 2011-09-27T07:49:38.607000+00:00 test2 2011-11-06T13:51:36.955000+00:00 5
415 0 5810.0 3950.0 0.0 0 289 test2 2011-10-07T07:02:13.511000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
417 0 4990.0 4200.0 0.0 0 415 test2 2011-10-07T07:02:15.176000+00:00 test2 2011-12-05T13:51:36.955000+00:00 5
'''
        self.compare_eswc_data(response.content.decode('utf-8'), eswc_output_for_skeleton_235)


    def assert_skeletons_by_node_labels(self, label_ids, expected_response):
        self.fake_authentication()
        url = f'/{self.test_project_id}/skeletons/node-labels'

        response = self.client.post(url, {'label_ids': label_ids})

        self.assertStatus(response)
        self.assertJSONEqual(response.content.decode('utf-8'), expected_response)


    def test_skeletons_by_node_labels_0(self):
        self.assert_skeletons_by_node_labels([], [])


    def test_skeletons_by_node_labels_not_label_id(self):
        """given ID of a non-label class instance associated with the skeleton node, skeletons associated with that
        ID should not be returned
        """
        self.assert_skeletons_by_node_labels([235], [])


    def test_skeletons_by_node_labels_1(self):
        """label with id=2342 appears on a single skeleton, which has id=373
        """
        self.assert_skeletons_by_node_labels([2342], [[2342, [373]]])


    def test_skeletons_by_node_labels_1_nonexistent(self):
        """nonexistent label does not error
        """
        self.assert_skeletons_by_node_labels([999999999], [])


    def test_skeletons_by_node_labels_multiple(self):
        expected_result = [[351, [1, 235]], [2342, [373]]]
        self.assert_skeletons_by_node_labels([2342, 351], expected_result)


    def test_skeleton_validity_list(self):
        self.fake_authentication()

        # Query all valid skeletons with a GET request
        url = '/%d/skeletons/validity' % self.test_project_id
        response = self.client.get(url, {
            'skeleton_ids': [2388, 235, 373, 2411, 1, 361, 2364, 2451, 9999, -1],
        })
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([2388, 235, 373, 2411, 1, 361, 2364, 2451])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))

        # Query all valid skeletons with a POST request
        url = '/%d/skeletons/validity' % self.test_project_id
        response = self.client.post(url, {
            'skeleton_ids': [2388, 235, 373, 2411, 1, 361, 2364, 2451, 9999, -1],
        })
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([2388, 235, 373, 2411, 1, 361, 2364, 2451])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))

        # Query all invalid skeletons with a GET request
        url = '/%d/skeletons/validity' % self.test_project_id
        response = self.client.get(url, {
            'skeleton_ids': [2388, 235, 373, 2411, 1, 361, 2364, 2451, 9999, -1],
            'return_invalid': True,
        })
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([9999, -1])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))

        # Query all invalid skeletons with a POST request
        url = '/%d/skeletons/validity' % self.test_project_id
        response = self.client.post(url, {
            'skeleton_ids': [2388, 235, 373, 2411, 1, 361, 2364, 2451, 9999, -1],
            'return_invalid': True,
        })
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = frozenset([9999, -1])
        self.assertEqual(expected_result, frozenset(parsed_response))
        # Also check response length to be sure there were no duplicates.
        self.assertEqual(len(expected_result), len(parsed_response))


    def test_skeleton_id_change(self):
        self.fake_authentication()

        orig_skeleton_id = 361
        orig_neuron_id = _get_neuronname_from_skeletonid(self.test_project_id,
                orig_skeleton_id)['neuronid']

        # Choose IDs that are larger than the current counter value
        current_max_concept_id = get_last_concept_id()
        new_skeleton_id = current_max_concept_id + 7789110
        new_neuron_id = current_max_concept_id + 7789111

        existing_objects = ClassInstance.objects.filter(id=new_skeleton_id).exists()
        self.assertFalse(existing_objects)
        neuron_id = _get_neuronname_from_skeletonid(self.test_project_id,
                orig_skeleton_id)['neuronid']

        # Assume failure without admin permissions in project
        response = self.client.post(f'/{self.test_project_id}/skeletons/{orig_skeleton_id}/id',
                {'new_skeleton_id': new_skeleton_id})
        parsed_response = response.content.decode('utf-8')

        self.assertStatus(response, code=403)
        self.assertTrue("PermissionError" in parsed_response)

        existing_objects = ClassInstance.objects.filter(id=new_skeleton_id).exists()
        self.assertFalse(existing_objects)

        new_current_max_concept_id = get_last_concept_id()
        self.assertEqual(current_max_concept_id, new_current_max_concept_id)

        # Assign admin permission and try again
        assign_perm('can_administer', self.test_user, self.test_project)

        response = self.client.post(f'/{self.test_project_id}/skeletons/{orig_skeleton_id}/id',
                {'new_skeleton_id': new_skeleton_id})
        parsed_response = response.content.decode('utf-8')
        self.assertStatus(response)

        self.assertFalse(ClassInstance.objects.filter(id=orig_skeleton_id).exists())
        self.assertTrue(ClassInstance.objects.filter(id=new_skeleton_id).exists())

        new_current_max_concept_id = get_last_concept_id()
        self.assertNotEqual(current_max_concept_id, new_current_max_concept_id)
        self.assertEqual(new_current_max_concept_id, new_skeleton_id)

        # Update also neuron ID
        response = self.client.post(f'/{self.test_project_id}/skeletons/{new_skeleton_id}/id',
                {'new_skeleton_id': new_skeleton_id, 'new_neuron_id': new_neuron_id})
        parsed_response = response.content.decode('utf-8')
        self.assertStatus(response)

        self.assertFalse(ClassInstance.objects.filter(id=orig_skeleton_id).exists())
        self.assertTrue(ClassInstance.objects.filter(id=new_skeleton_id).exists())

        new_current_max_concept_id = get_last_concept_id()
        self.assertNotEqual(current_max_concept_id, new_current_max_concept_id)
        self.assertEqual(new_current_max_concept_id, new_neuron_id)

        self.assertFalse(ClassInstance.objects.filter(id=neuron_id).exists())
        self.assertTrue(ClassInstance.objects.filter(id=new_neuron_id).exists())


class SkeletonsApiTransactionTests(CatmaidApiTransactionTestCase):

    def test_import_skeleton(self):
        self.fake_authentication()

        orig_skeleton_id = 235
        response = self.client.get('/%d/skeleton/%d/swc' % (self.test_project_id, orig_skeleton_id))
        self.assertStatus(response)
        orig_swc_string = response.content.decode('utf-8')

        n_orig_skeleton_nodes = Treenode.objects.filter(skeleton_id=orig_skeleton_id).count()

        # Try inserting without permission and expect fail
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                                    {'file.swc': ''})
        self.assertTrue("PermissionError" in response.content.decode('utf-8'))

        # Add permission and expect success
        swc_file = StringIO(orig_swc_string)
        assign_perm('can_import', self.test_user, self.test_project)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file, 'name': 'test'})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        new_skeleton_id = parsed_response['skeleton_id']
        id_map = parsed_response['node_id_map']

        skeleton = ClassInstance.objects.get(id=new_skeleton_id)
        model_rel = ClassInstanceClassInstance.objects.get(class_instance_a=skeleton,
                relation__relation_name='model_of')
        neuron = model_rel.class_instance_b
        self.assertEqual(neuron.id, parsed_response['neuron_id'])
        self.assertEqual('test', neuron.name)

        for tn in Treenode.objects.filter(skeleton_id=orig_skeleton_id):
            new_tn = Treenode.objects.get(id=id_map[str(tn.id)])
            self.assertEqual(new_skeleton_id, new_tn.skeleton_id)
            if tn.parent_id:
                self.assertEqual(id_map[str(tn.parent_id)], new_tn.parent_id)
            self.assertEqual(tn.location_x, new_tn.location_x)
            self.assertEqual(tn.location_y, new_tn.location_y)
            self.assertEqual(tn.location_z, new_tn.location_z)
            self.assertEqual(max(tn.radius, 0), max(new_tn.radius, 0))


        # Remember current edit time for later
        last_neuron_id = neuron.id
        last_skeleton_id = skeleton.id
        last_neuron_edit_time = neuron.edition_time
        last_skeleton_edit_time = skeleton.edition_time


        # Test replacing the imported neuron without forcing an update and
        # auto_id disabled.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test2', 'neuron_id':
                    neuron.id, 'auto_id': False})

        transaction.commit()

        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                "error": "The passed in neuron ID is already in use and neither of the parameters force or auto_id are set to true."}
        for k,v in expected_result.items():
            self.assertTrue(k in parsed_response)
            self.assertEqual(parsed_response[k], v)


        # Test replacing the imported neuron without forcing an update and
        # auto_id enabled (default).
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test2', 'neuron_id': neuron.id})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        # Make sure there is still only one skeleton
        neuron.refresh_from_db()
        linked_skeletons = ClassInstanceClassInstance.objects.filter(
                class_instance_b_id=neuron.id,
                relation__relation_name='model_of',
                class_instance_a__class_column__class_name='skeleton')
        self.assertEqual(len(linked_skeletons), 1)
        self.assertEqual(neuron.name, 'test')
        self.assertEqual(neuron.id, last_neuron_id)
        self.assertEqual(neuron.edition_time, last_neuron_edit_time)
        self.assertNotEqual(neuron.id, parsed_response['neuron_id'])

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)


        # Test replacing the imported neuron with forcing an update. In this
        # case we expect the neuron and skeleton to be replaced.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test2', 'neuron_id': neuron.id,
                    'force': True})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        # Make sure there is still only one skeleton
        neuron.refresh_from_db()
        replaced_skeletons = ClassInstanceClassInstance.objects.filter(
                class_instance_b_id=neuron.id,
                relation__relation_name='model_of',
                class_instance_a__class_column__class_name='skeleton')
        self.assertEqual(len(replaced_skeletons), 1)
        self.assertEqual(neuron.id, parsed_response['neuron_id'])
        self.assertEqual(neuron.name, 'test2')
        self.assertEqual(neuron.id, last_neuron_id)
        self.assertNotEqual(neuron.edition_time, last_neuron_edit_time)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)


        # Make sure we work with most recent skeleton data
        skeleton = ClassInstance.objects.get(pk=parsed_response['skeleton_id'])

        # Test replacing the imported skeleton without forcing an update and
        # auto_id disabled.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test2', 'skeleton_id':
                    skeleton.id, 'auto_id': False})

        transaction.commit()

        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                "error": "The passed in skeleton ID is already in use and neither of the parameters force or auto_id are set to true."}
        for k,v in expected_result.items():
            self.assertTrue(k in parsed_response)
            self.assertEqual(parsed_response[k], v)


        # Test replacing the imported skeleton without forcing an update and
        # auto_id enabled (default). We expect a new skeleton (and neuron) to be
        # created.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test3', 'skeleton_id': skeleton.id})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        last_skeleton_id = skeleton.id
        neuron = ClassInstance.objects.get(pk=parsed_response['neuron_id'])
        skeleton = ClassInstance.objects.get(pk=parsed_response['skeleton_id'])


        # Make sure there is still only one skeleton
        linked_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(linked_neurons), 1)
        self.assertEqual(neuron.name, 'test3')
        self.assertEqual(skeleton.name, 'test3')
        self.assertNotEqual(neuron.id, last_neuron_id)
        self.assertNotEqual(skeleton.id, last_skeleton_id)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        transaction.commit()

        # Test replacing the imported neuron with forcing an update
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.swc': swc_file2, 'name': 'test2', 'skeleton_id': skeleton.id,
                    'force': True})

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        last_skeleton_edit_time = skeleton.edition_time

        # Make sure there is still only one skeleton
        skeleton.refresh_from_db()

        replaced_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(replaced_neurons), 1)
        self.assertEqual(skeleton.id, parsed_response['skeleton_id'])
        self.assertEqual(skeleton.name, 'test2')
        self.assertNotEqual(skeleton.edition_time, last_skeleton_edit_time)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        transaction.commit()


    def test_import_skeleton_eswc(self):
        self.fake_authentication()

        orig_skeleton_id = 235
        orig_neuron_id = _get_neuronname_from_skeletonid(self.test_project_id,
                orig_skeleton_id)['neuronid']

        response = self.client.get('/%d/skeleton/%d/eswc' % (self.test_project_id, orig_skeleton_id))
        self.assertStatus(response)
        orig_swc_string = response.content.decode('utf-8')

        n_orig_skeleton_nodes = Treenode.objects.filter(skeleton_id=orig_skeleton_id).count()

        # Try inserting without permission and expect fail
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                                    {'file.eswc': ''})
        self.assertTrue("PermissionError" in response.content.decode('utf-8'))

        # Add permission and expect success
        swc_file = StringIO(orig_swc_string)
        assign_perm('can_import', self.test_user, self.test_project)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file, 'name': 'test'})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        new_skeleton_id = parsed_response['skeleton_id']
        id_map = parsed_response['node_id_map']

        skeleton = ClassInstance.objects.get(id=new_skeleton_id)
        model_rel = ClassInstanceClassInstance.objects.get(class_instance_a=skeleton,
                relation__relation_name='model_of')
        neuron = model_rel.class_instance_b
        self.assertEqual(neuron.id, parsed_response['neuron_id'])
        self.assertEqual('test', neuron.name)

        user_name_map = dict(User.objects.all().values_list('id', 'username'))

        for tn in Treenode.objects.filter(skeleton_id=orig_skeleton_id):
            new_tn = Treenode.objects.get(id=id_map[str(tn.id)])
            self.assertEqual(new_skeleton_id, new_tn.skeleton_id)
            if tn.parent_id:
                self.assertEqual(id_map[str(tn.parent_id)], new_tn.parent_id)
            self.assertEqual(tn.location_x, new_tn.location_x)
            self.assertEqual(tn.location_y, new_tn.location_y)
            self.assertEqual(tn.location_z, new_tn.location_z)
            self.assertEqual(user_name_map[tn.user_id], user_name_map[new_tn.user_id])
            self.assertEqual(user_name_map[tn.editor_id], user_name_map[new_tn.editor_id])
            self.assertEqual(tn.creation_time, new_tn.creation_time)
            self.assertEqual(tn.confidence, new_tn.confidence)
            self.assertEqual(max(tn.radius, 0), max(new_tn.radius, 0))

        # Remember current edit time for later
        last_neuron_id = neuron.id
        last_skeleton_id = skeleton.id
        last_neuron_edit_time = neuron.edition_time
        last_skeleton_edit_time = skeleton.edition_time

        # Since no annotations were provided, we expect the default 'Import'
        # annotation to be the only one after the import.
        new_neuron_annotations = list(annotations_for_skeleton(self.test_project_id, new_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations, ['Import'])

        # Add a test annotation
        test_annotation = 'test-annotation'
        _annotate_entities(self.test_project_id, [neuron.id],
                {test_annotation: {'user_id': self.test_user_id}})

        new_neuron_annotations = set(annotations_for_skeleton(self.test_project_id, new_skeleton_id).keys())
        new_test_annotations = set(['Import', test_annotation])
        self.assertEqual(new_neuron_annotations, new_test_annotations)

        # Test replacing the imported neuron without forcing an update and
        # auto_id disabled.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test2', 'neuron_id':
                    neuron.id, 'auto_id': False})

        transaction.commit()

        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                "error": "The passed in neuron ID is already in use and neither of the parameters force or auto_id are set to true."}
        for k,v in expected_result.items():
            self.assertTrue(k in parsed_response)
            self.assertEqual(parsed_response[k], v)

        # Make sure no annotation changed
        new_neuron_annotations_test_1 = set(annotations_for_skeleton(self.test_project_id, new_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_1, new_test_annotations)

        # Test replacing the imported neuron without forcing an update and
        # auto_id enabled (default). This should lead to a new neuron to be
        # created (including a new skeleton).
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test3', 'neuron_id': neuron.id})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        # Make sure there is still only one skeleton
        neuron.refresh_from_db()
        linked_skeletons = ClassInstanceClassInstance.objects.filter(
                class_instance_b_id=neuron.id,
                relation__relation_name='model_of',
                class_instance_a__class_column__class_name='skeleton')
        self.assertEqual(len(linked_skeletons), 1)
        self.assertEqual(neuron.name, 'test')
        self.assertEqual(neuron.id, last_neuron_id)
        self.assertEqual(neuron.edition_time, last_neuron_edit_time)
        self.assertNotEqual(neuron.id, parsed_response['neuron_id'])

        # Make sure no annotation changed
        new_neuron_annotations_test_1 = set(annotations_for_skeleton(self.test_project_id, new_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_1, new_test_annotations)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        transaction.commit()

        # Test replacing the imported neuron with forcing an update. But since
        # auto_id defaults to True, a new neuron is created
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test4', 'neuron_id': neuron.id,
                    'force': True, 'annotations': ['xyz1']})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        # Make sure there is still only one skeleton
        neuron.refresh_from_db()
        replaced_skeletons = ClassInstanceClassInstance.objects.filter(
                class_instance_b_id=neuron.id,
                relation__relation_name='model_of',
                class_instance_a__class_column__class_name='skeleton')
        self.assertEqual(len(replaced_skeletons), 1)
        self.assertEqual(neuron.id, parsed_response['neuron_id'])
        self.assertEqual(neuron.name, 'test4')
        self.assertEqual(neuron.id, last_neuron_id)
        self.assertNotEqual(neuron.edition_time, last_neuron_edit_time)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        replaced_skeleton_id = parsed_response['skeleton_id']
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=replaced_skeleton_id).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        # Make sure we work with most recent skeleton data
        last_skeleton = skeleton
        skeleton = ClassInstance.objects.get(pk=replaced_skeleton_id)

        updated_test_annotations = new_test_annotations.union(set(['xyz1']))

        # Make sure the neuron has the requested additional annotation
        new_neuron_annotations_test_2 = set(annotations_for_skeleton(self.test_project_id, replaced_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_2, updated_test_annotations)

        # Test replacing the imported skeleton without forcing an update and
        # auto_id disabled.
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test5', 'skeleton_id':
                    skeleton.id, 'auto_id': False})

        transaction.commit()

        self.assertEqual(response.status_code, 400)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_result = {
                "error": "The passed in skeleton ID is already in use and neither of the parameters force or auto_id are set to true."}
        for k,v in expected_result.items():
            self.assertTrue(k in parsed_response)
            self.assertEqual(parsed_response[k], v)

        # Make sure no annotation changed
        new_neuron_annotations_test_3 = set(annotations_for_skeleton(self.test_project_id, replaced_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_3, updated_test_annotations)

        # Test replacing the imported skeleton without forcing an update and
        # auto_id enabled (default).
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test6', 'skeleton_id':
                    skeleton.id, 'annotations': ['xyz']})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        last_skeleton_id = skeleton.id
        noop_update_skeleton_id = parsed_response['skeleton_id']
        skeleton = ClassInstance.objects.get(pk=noop_update_skeleton_id)
        neuron = ClassInstance.objects.get(pk=parsed_response['neuron_id'])

        # Make sure there is still only one skeleton
        linked_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(linked_neurons), 1)
        self.assertEqual(neuron.name, 'test6')
        self.assertEqual(skeleton.name, 'test6')
        self.assertNotEqual(neuron.id, last_neuron_id)
        self.assertNotEqual(skeleton.id, last_skeleton_id)

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=parsed_response['skeleton_id']).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        # Make sure the new resulting skeleton has only the passed in
        # annotations (xyz), because force = False and auto_id = True, a new
        # neuron was created for the requested skeleton.
        new_neuron_annotations_test_5 = set(annotations_for_skeleton(
                self.test_project_id, noop_update_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_5, set(['xyz']))

        # Add a test annotations to be able to differentiate this neuron from
        # the next import attempt.
        _annotate_entities(self.test_project_id, [neuron.id],
                {test_annotation: {'user_id': self.test_user_id}})

        # Test replacing the imported neuron with forcing an update
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test7', 'skeleton_id': skeleton.id,
                    'force': True, 'annotations': ['xyz2']})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        last_skeleton_edit_time = skeleton.edition_time

        # We now expect the union of the existing and the passed in anno
        skeleton.refresh_from_db()

        post_force_update_skeleton_id = parsed_response['skeleton_id']
        replaced_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(replaced_neurons), 1)
        self.assertEqual(skeleton.id, post_force_update_skeleton_id)
        self.assertEqual(skeleton.name, 'test7')
        self.assertNotEqual(skeleton.edition_time, last_skeleton_edit_time)

        # Make sure no annotation changed
        new_neuron_annotations_test_6 = set(annotations_for_skeleton(
                self.test_project_id, post_force_update_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_6, set([test_annotation, 'xyz', 'xyz2']))

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=post_force_update_skeleton_id).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        # Test replacing the imported neuron with forcing an update and removing
        # all exisiting annotations
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test8', 'skeleton_id': skeleton.id,
                    'force': True, 'replace_annotations': True, 'annotations': ['xyz3']})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        last_skeleton_edit_time = skeleton.edition_time

        # We now expect the union of the existing and the passed in anno
        skeleton.refresh_from_db()

        post_force_update_skeleton_id = parsed_response['skeleton_id']
        replaced_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(replaced_neurons), 1)
        self.assertEqual(skeleton.id, post_force_update_skeleton_id)
        self.assertEqual(skeleton.name, 'test8')
        self.assertNotEqual(skeleton.edition_time, last_skeleton_edit_time)

        post_force_update_neuron_id = replaced_neurons[0].class_instance_b_id

        # Make sure no annotation changed
        new_neuron_annotations_test_7 = set(annotations_for_skeleton(
                self.test_project_id, post_force_update_skeleton_id).keys())
        self.assertEqual(new_neuron_annotations_test_7, set(['xyz3']))

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=post_force_update_skeleton_id).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

        # Test replacing the imported neuron with forcing an update and removing
        # all exisiting annotations
        swc_file2 = StringIO(orig_swc_string)
        response = self.client.post('/%d/skeletons/import' % (self.test_project_id,),
                {'file.eswc': swc_file2, 'name': 'test9',
                    'skeleton_id': post_force_update_skeleton_id,
                    'neuron_id': post_force_update_neuron_id, 'force': True,
                    'auto_id': False, 'annotations': ['xyz4']})

        transaction.commit()

        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))

        last_skeleton_edit_time = skeleton.edition_time

        # We now expect the union of the existing and the passed in anno
        skeleton.refresh_from_db()

        post_force_update_skeleton_id_2 = parsed_response['skeleton_id']
        replaced_neurons = ClassInstanceClassInstance.objects.filter(
                class_instance_a_id=skeleton.id,
                relation__relation_name='model_of',
                class_instance_b__class_column__class_name='neuron')
        self.assertEqual(len(replaced_neurons), 1)
        self.assertEqual(skeleton.id, post_force_update_skeleton_id_2)
        self.assertEqual(skeleton.name, 'test9')
        self.assertNotEqual(skeleton.edition_time, last_skeleton_edit_time)

        # Make sure our annotation was added
        new_neuron_annotations_test_7 = set(annotations_for_skeleton(
                self.test_project_id, post_force_update_skeleton_id_2).keys())
        self.assertEqual(new_neuron_annotations_test_7, set(['xyz3', 'xyz4']))

        # Make sure there are as many nodes as expected for the imported
        # skeleton.
        n_skeleton_nodes = Treenode.objects.filter(skeleton_id=post_force_update_skeleton_id_2).count()
        self.assertEqual(n_skeleton_nodes, n_orig_skeleton_nodes)

    def test_skeleton_deletion(self):
        self.fake_authentication()
        skeleton_id = 1
        neuron_id = 2

        count_logs = lambda: Log.objects.all().count()
        log_count = count_logs()

        response = self.client.post(
            '/%d/skeletons/%s/delete' % (self.test_project_id, skeleton_id))
        self.assertStatus(response)
        parsed_response = json.loads(response.content.decode('utf-8'))
        expected_response = {
                'success': "Deleted neuron #2 as well as its skeletons and annotations.",
                "skeleton_ids": [skeleton_id]}
        self.assertEqual(parsed_response, expected_response)

        self.assertEqual(0, Treenode.objects.filter(skeleton_id=skeleton_id).count())
        self.assertEqual(0, ClassInstanceClassInstance.objects.filter(class_instance_b=neuron_id).count())
        self.assertEqual(0, ClassInstance.objects.filter(id=skeleton_id).count())
        self.assertEqual(0, ClassInstance.objects.filter(id=neuron_id).count())
        self.assertEqual(0, TreenodeClassInstance.objects.filter(class_instance=skeleton_id).count())
        # This is a TCI related to a treenode included in the skeleton
        self.assertEqual(0, TreenodeClassInstance.objects.filter(id=353).count())

        self.assertEqual(log_count + 1, count_logs())
