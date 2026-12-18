# -*- coding: utf-8 -*-
"""Label spaces hold the labels of label volumes (e.g. painting layers of the
"label" volume type). Each label is a class instance of class "volumelabel",
whose ID is the value painted into the volume. Labels are "member_of" a
class instance of class "labelspace", and stacks are linked to the label
space they use with the stack class instance relation "uses_labels_from". All
label volumes of a stack share its label space, so that labels are unique
across users. For now, a stack uses at most one label space.

Labels are created by users, a label space only lists these. Label volumes
can contain other values too, e.g. imported data.
"""

from typing import Any, Dict, Optional, Tuple

from django.contrib.auth.models import User
from django.db import connection, transaction
from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator

from rest_framework.decorators import api_view
from rest_framework.views import APIView

from catmaid.control.authentication import (can_edit_or_fail,
        requires_user_role)
from catmaid.models import (Class, ClassInstance, ClassInstanceClassInstance,
        ProjectStack, Relation, Stack, StackClassInstance, UserRole)


needed_classes = {
    'labelspace': 'A space of labels, used by label volumes of stacks',
    'volumelabel': 'A label of label volumes, its ID is the painted value',
}

needed_relations = {
    'member_of': 'Something is a member of sth. else.',
    'uses_labels_from': 'A stack uses labels from a label space',
}

# Namespace of the PostgreSQL advisory locks that serialize the creation of
# label spaces and their classes in a project: the characters "LS", 0x4c53.
ADVISORY_LOCK_NAMESPACE = 0x4c53


def get_label_space_ontology(project_id, user: Optional[User] = None,
                             create: bool = False) -> Optional[Dict[str, int]]:
    """IDs of the classes and relations label spaces need, by name. If any is
    missing, None is returned, or, if create is true, they are created. This
    has to run in a transaction then.
    """
    names = list(needed_classes.keys())
    ids = dict(Class.objects.filter(project_id=project_id, class_name__in=names)
               .values_list('class_name', 'id'))
    ids.update(Relation.objects.filter(project_id=project_id,
                                       relation_name__in=list(needed_relations.keys()))
               .values_list('relation_name', 'id'))
    if len(ids) == len(needed_classes) + len(needed_relations):
        return ids
    if not create:
        return None

    for name, description in needed_classes.items():
        c, _ = Class.objects.get_or_create(project_id=project_id, class_name=name,
                defaults={'user': user, 'description': description})
        ids[name] = c.id
    for name, description in needed_relations.items():
        r, _ = Relation.objects.get_or_create(project_id=project_id,
                relation_name=name, defaults={'user': user,
                                              'description': description})
        ids[name] = r.id
    return ids


def find_label_space(project_id, stack_id) -> Optional[ClassInstance]:
    """The label space a stack uses in a project, if any."""
    link = StackClassInstance.objects.filter(project_id=project_id,
            stack_id=stack_id, relation__relation_name='uses_labels_from',
            class_instance__class_column__class_name='labelspace') \
        .select_related('class_instance').order_by('id').first()
    return link.class_instance if link else None


def get_or_create_label_space(project_id, stack: Stack, user: User) -> ClassInstance:
    """The label space of a stack, which is created if it doesn't exist yet.
    This has to run in a transaction.
    """
    label_space = find_label_space(project_id, stack.id)
    if label_space:
        return label_space

    # Serialize the creation of label spaces and their classes in this
    # project and check again.
    cursor = connection.cursor()
    cursor.execute('SELECT pg_advisory_xact_lock(%s, %s)',
                   (ADVISORY_LOCK_NAMESPACE, int(project_id)))
    label_space = find_label_space(project_id, stack.id)
    if label_space:
        return label_space

    ontology = get_label_space_ontology(project_id, user, create=True)
    assert ontology is not None
    label_space = ClassInstance.objects.create(user=user, project_id=project_id,
            class_column_id=ontology['labelspace'], name=f'Labels of {stack.title}')
    StackClassInstance.objects.create(user=user, project_id=project_id,
            relation_id=ontology['uses_labels_from'], stack=stack,
            class_instance=label_space)
    return label_space


def label_info(label: ClassInstance, label_space_id) -> Dict[str, Any]:
    return {
        'id': label.id,
        'name': label.name,
        'user_id': label.user_id,
        'creation_time': label.creation_time.isoformat(),
        'edition_time': label.edition_time.isoformat(),
        'label_space_id': label_space_id,
    }


def label_space_info(project_id, stack_id,
                     label_space: Optional[ClassInstance]) -> Dict[str, Any]:
    if not label_space:
        return {
            'id': None,
            'name': None,
            'stack_id': int(stack_id),
            'labels': [],
        }
    labels = ClassInstance.objects.filter(project_id=project_id,
            class_column__class_name='volumelabel',
            cici_via_a__relation__relation_name='member_of',
            cici_via_a__class_instance_b=label_space).order_by('id')
    return {
        'id': label_space.id,
        'name': label_space.name,
        'stack_id': int(stack_id),
        'labels': [label_info(label, label_space.id) for label in labels],
    }


def get_project_stack(project_id, stack_id) -> Stack:
    """A stack that is linked to a project."""
    link = get_object_or_404(ProjectStack.objects.select_related('stack'),
                             project_id=project_id, stack_id=stack_id)
    return link.stack


def get_volume_label(project_id, label_id) -> ClassInstance:
    return get_object_or_404(ClassInstance, pk=label_id, project_id=project_id,
                             class_column__class_name='volumelabel')


def add_label(project_id, stack: Stack, user: User, name: str = '',
              max_value: Optional[int] = None) -> Tuple[ClassInstance, ClassInstance]:
    """Create a new label of a user in the label space of a stack, which is
    created if needed. Fails if the new label ID is larger than max_value.
    Returns the label and the label space. This has to run in a transaction.
    """
    space = get_or_create_label_space(project_id, stack, user)
    ontology = get_label_space_ontology(project_id)
    assert ontology is not None
    label = ClassInstance.objects.create(user=user, project_id=project_id,
            class_column_id=ontology['volumelabel'], name=name)
    if max_value is not None and label.id > max_value:
        raise ValueError(f'The new label ID {label.id} is larger than '
                         f'{max_value}, the largest value the label volume '
                         'can store')
    ClassInstanceClassInstance.objects.create(user=user, project_id=project_id,
            relation_id=ontology['member_of'], class_instance_a=label,
            class_instance_b=space)
    return label, space


class LabelSpaceDetail(APIView):

    @method_decorator(requires_user_role([UserRole.Browse, UserRole.Annotate]))
    def get(self, request:HttpRequest, project_id, stack_id) -> JsonResponse:
        """Get the label space of a stack with all its labels.

        Without label space, its "id" is null and it has no labels. Labels
        have an "id" (the label value), "name" (empty by default), "user_id",
        "creation_time", "edition_time" and "label_space_id".
        ---
        parameters:
        - name: project_id
          description: Project of the stack
          type: integer
          paramType: path
          required: true
        - name: stack_id
          description: The stack whose label space is returned
          type: integer
          paramType: path
          required: true
        """
        stack = get_project_stack(project_id, stack_id)
        space = find_label_space(project_id, stack.id)
        return JsonResponse(label_space_info(project_id, stack.id, space))

    @method_decorator(requires_user_role(UserRole.Annotate))
    def post(self, request:HttpRequest, project_id, stack_id) -> JsonResponse:
        """Get the label space of a stack with all its labels like GET, but
        create the label space first if the stack has none yet.
        ---
        parameters:
        - name: project_id
          description: Project of the stack
          type: integer
          paramType: path
          required: true
        - name: stack_id
          description: The stack whose label space is returned
          type: integer
          paramType: path
          required: true
        """
        stack = get_project_stack(project_id, stack_id)
        with transaction.atomic():
            space = get_or_create_label_space(project_id, stack, request.user)
        return JsonResponse(label_space_info(project_id, stack.id, space))


@api_view(['POST'])
@requires_user_role(UserRole.Annotate)
def create_label(request:HttpRequest, project_id, stack_id) -> JsonResponse:
    """Create a new label in the label space of a stack. If the stack has no
    label space yet, it is created. The new label belongs to the current user,
    its ID is the value to paint.
    ---
    parameters:
    - name: project_id
      description: Project of the stack
      type: integer
      paramType: path
      required: true
    - name: stack_id
      description: The stack whose label space gets the new label
      type: integer
      paramType: path
      required: true
    - name: name
      description: Name of the new label, empty by default
      type: string
      paramType: form
      required: false
    - name: max_value
      description: |
        Fail if the ID of the new label is larger, e.g. because a uint32
        label volume couldn't store it. Nothing is created then.
      type: integer
      paramType: form
      required: false
    """
    stack = get_project_stack(project_id, stack_id)
    name = str(request.data.get('name') or '')
    max_value = request.data.get('max_value')
    max_value = int(max_value) if max_value not in (None, '') else None

    with transaction.atomic():
        label, space = add_label(project_id, stack, request.user, name, max_value)

    label.refresh_from_db()
    return JsonResponse(label_info(label, space.id))


@api_view(['POST', 'DELETE'])
@requires_user_role(UserRole.Annotate)
def volume_label(request:HttpRequest, project_id, label_id) -> JsonResponse:
    """Rename (POST) or delete (DELETE) a label of a label space. This needs
    permission to edit the label, e.g. as its creator. Deleting a label
    doesn't change label volumes: voxels keep the value, which isn't reused.
    ---
    parameters:
    - name: project_id
      description: Project of the label
      type: integer
      paramType: path
      required: true
    - name: label_id
      description: The label to change
      type: integer
      paramType: path
      required: true
    - name: name
      description: The new name (POST), can be empty
      type: string
      paramType: form
      required: false
    """
    label = get_volume_label(project_id, label_id)
    can_edit_or_fail(request.user, label.id, 'class_instance')
    space_link = ClassInstanceClassInstance.objects.filter(class_instance_a=label,
            relation__relation_name='member_of').first()
    space_id = space_link.class_instance_b_id if space_link else None

    if request.method == 'DELETE':
        label.delete()
        return JsonResponse({
            'deleted': True,
            'id': int(label_id),
            'label_space_id': space_id,
        })

    name = request.data.get('name')
    if name is None:
        raise ValueError('Need parameter "name"')
    label.name = str(name)
    label.save()
    label.refresh_from_db()
    return JsonResponse(label_info(label, space_id))
