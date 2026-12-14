import pytest
from django.test import AsyncClient, SimpleTestCase, TestCase, override_settings
from channels.testing import WebsocketCommunicator
from channels.auth import get_user, login, logout
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from catmaid.consumers import (UpdateConsumer, RABBITMQ_CHANNEL_LAYER,
        broadcast_group_name, get_user_group_name, msg_all, msg_user)
from catmaid.models import User
from .common import CatmaidTestCase, CatmaidTransactionTestCase
import functools
import importlib.util
import json
from unittest import mock, skipUnless
from asgiref.sync import sync_to_async


@database_sync_to_async
def get_catmaid_user(username):
    try:
        return User.objects.get(username=username)
    except User.DoesNotExist:
        return User.objects.get(username='AnonymousUser')


class AuthWebsocketCommunicator(WebsocketCommunicator):
    def __init__(self, application, path, user, *args, **kwargs):
        super().__init__(self._asgi_with_user(application, user), path,
                         *args, **kwargs)

    @classmethod
    def _asgi_with_user(cls, asgi_app, user):
        """
        Update the scope of an ASGI app such that a particular user
        is already assumed to have been authenticated.
        """
        async def app(scope, receive, send):
            scope['user'] = user
            return await asgi_app(scope, receive, send)
        functools.update_wrapper(app, asgi_app)
        return app


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class TestWebsockets(CatmaidTransactionTestCase):

    async def test_basic_connection(self):
        client = AsyncClient()
        user = await get_catmaid_user('temporary')

        headers = [(b'origin', b'http://localhost:80')] # Bypass AllowedHostsOriginValidator
        communicator = AuthWebsocketCommunicator(UpdateConsumer.as_asgi(),
                                                 '/channels/updates', user,
                                                 headers=headers)
        connected, subprotocol = await communicator.connect()
        assert connected

        await communicator.disconnect()


def expected_message(event_name, data):
    return {
        'type': 'user.message',
        'data': json.dumps({
            'event': event_name,
            'payload': data,
        }),
    }


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class TestGroupMessages(SimpleTestCase):

    async def test_msg_user(self):
        channel_layer = get_channel_layer()
        channel = await channel_layer.new_channel()
        await channel_layer.group_add(get_user_group_name(42), channel)

        # Messages are sent from synchronous code, like in views and tasks.
        await sync_to_async(msg_user)(42, 'test-event', {'a': 1})

        message = await channel_layer.receive(channel)
        self.assertEqual(expected_message('test-event', {'a': 1}), message)

    async def test_msg_all(self):
        channel_layer = get_channel_layer()
        channel = await channel_layer.new_channel()
        await channel_layer.group_add(broadcast_group_name, channel)

        await sync_to_async(msg_all)('test-event', {'a': 1})

        message = await channel_layer.receive(channel)
        self.assertEqual(expected_message('test-event', {'a': 1}), message)

    @override_settings(CHANNEL_LAYERS={})
    def test_no_channel_layer(self):
        # Without channel layer, messages are dropped without error.
        msg_user(42, 'test-event', {'a': 1})
        msg_all('test-event', {'a': 1})


@skipUnless(importlib.util.find_spec('channels_rabbitmq'), 'channels_rabbitmq is not installed')
class TestRabbitmqGroupMessages(SimpleTestCase):
    """The RabbitMQ channel layer can't be used without a running event loop,
    messages are therefore published directly to its groups exchange.
    """

    def publish(self, send):
        with mock.patch('catmaid.consumers.pools') as pools:
            producer = pools.producers.__getitem__.return_value \
                    .acquire.return_value.__enter__.return_value
            send()
        pools.producers.__getitem__.assert_called_once()
        producer.publish.assert_called_once()
        connection = pools.producers.__getitem__.call_args.args[0]
        return connection, producer.publish.call_args

    def assertGroupMessage(self, publish_call, group, message):
        from channels_rabbitmq.util import GroupRecipient, deserialize_message
        recipient, data = deserialize_message(publish_call.args[0])
        self.assertEqual(GroupRecipient(group), recipient)
        self.assertEqual(message, data)
        self.assertEqual(group, publish_call.kwargs['routing_key'])

    @override_settings(CHANNEL_LAYERS={"default": {
        "BACKEND": RABBITMQ_CHANNEL_LAYER,
        "CONFIG": {
            "host": "amqp://catmaid:secret@rabbitmq:5673/%2F",
            "groups_exchange": "catmaid-groups",
        },
    }})
    def test_msg_user(self):
        connection, publish_call = self.publish(
                lambda: msg_user(42, 'test-event', {'a': 1}))

        self.assertEqual('rabbitmq', connection.hostname)
        self.assertEqual(5673, connection.port)
        self.assertEqual('/', connection.virtual_host)
        exchange = publish_call.kwargs['exchange']
        self.assertEqual('catmaid-groups', exchange.name)
        self.assertEqual('direct', exchange.type)
        self.assertEqual([exchange], publish_call.kwargs['declare'])
        self.assertGroupMessage(publish_call, get_user_group_name(42),
                expected_message('test-event', {'a': 1}))

    @override_settings(CHANNEL_LAYERS={"default": {
        "BACKEND": RABBITMQ_CHANNEL_LAYER,
    }})
    def test_msg_all_with_defaults(self):
        connection, publish_call = self.publish(
                lambda: msg_all('test-event', {'a': 1}))

        # channels_rabbitmq's defaults
        self.assertEqual('127.0.0.1', connection.hostname)
        self.assertEqual('asgi', connection.virtual_host)
        self.assertEqual('groups', publish_call.kwargs['exchange'].name)
        self.assertGroupMessage(publish_call, broadcast_group_name,
                expected_message('test-event', {'a': 1}))
