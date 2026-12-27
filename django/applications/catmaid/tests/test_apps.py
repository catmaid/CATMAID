# -*- coding: utf-8 -*-

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.checks import registry
from django.test import TestCase, override_settings

from catmaid.apps import check_superuser
from catmaid.models import Project


class SuperuserCheckTests(TestCase):
    """Test the system check that looks for a usable superuser."""

    def setUp(self):
        # A local settings.py might define this. The original settings are
        # restored after each test.
        no_system_user = override_settings()
        no_system_user.enable()
        self.addCleanup(no_system_user.disable)
        if hasattr(settings, 'SYSTEM_USER_ID'):
            del settings.SYSTEM_USER_ID

        # Migrations can create users and projects
        User = get_user_model()
        User.objects.filter(is_superuser=True).update(is_superuser=False)
        Project.objects.exclude(pk=settings.ONTOLOGY_DUMMY_PROJECT_ID).delete()

    def create_superuser_and_project(self):
        # Creating a project requires a superuser
        user = get_user_model().objects.create(username='check-test-user',
            is_superuser=True)
        Project.objects.create(title='Test project')
        return user

    def assert_warning(self, text):
        messages = check_superuser(None)
        self.assertEqual(len(messages), 1)
        self.assertIn(text, messages[0].msg)
        # Errors would prevent management commands from running
        self.assertFalse(messages[0].is_serious())

    def test_check_is_registered(self):
        self.assertIn(check_superuser, registry.registry.get_checks())

    def test_no_projects(self):
        get_user_model().objects.create(username='check-test-user')
        self.assertEqual(check_superuser(None), [])

    def test_no_superuser(self):
        user = self.create_superuser_and_project()
        user.is_superuser = False
        user.save()
        self.assert_warning('at least one superuser')

    def test_superuser(self):
        self.create_superuser_and_project()
        self.assertEqual(check_superuser(None), [])

    def test_system_user_id(self):
        superuser = self.create_superuser_and_project()
        user = get_user_model().objects.create(username='check-test-user-2')

        with self.settings(SYSTEM_USER_ID=superuser.id):
            self.assertEqual(check_superuser(None), [])
        with self.settings(SYSTEM_USER_ID=user.id):
            self.assert_warning('is no superuser')
        with self.settings(SYSTEM_USER_ID=-1):
            self.assert_warning('Could not find any user')
