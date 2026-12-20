import json
import logging

from asgiref.sync import async_to_sync
from kombu import Connection, Exchange, pools

from channels.generic.websocket import WebsocketConsumer
from channels.layers import get_channel_layer

from django.conf import settings

logger = logging.getLogger(__name__)


broadcast_group_name = 'broadcast'

RABBITMQ_CHANNEL_LAYER = 'channels_rabbitmq.core.RabbitmqChannelLayer'

# Defaults of channels_rabbitmq's RabbitmqChannelLayer
RABBITMQ_DEFAULT_HOST = 'amqp://guest:guest@127.0.0.1/asgi'
RABBITMQ_DEFAULT_GROUPS_EXCHANGE = 'groups'


# The answer to a client's keep-alive "ping" event
pong_message = json.dumps({'event': 'pong', 'payload': None})


def get_user_group_name(user_id):
    return f"updates-{user_id}"

class UpdateConsumer(WebsocketConsumer):

    def connect(self):
        """Add connecting users to user group so they can receive messages from the
        server.
        """
        # Don't do anything, if there is no channels layer.
        if not self.channel_layer:
            logger.error("UpdateConsumer: can't handle WebSockets connection, no channels layer")
            return
        # Messages are only sent to logged in users, anonymous users don't need
        # to keep a connection open.
        user = self.scope.get("user")
        if not user or not user.is_authenticated:
            self.close()
            return
        # Add user to the matching user group and to broadcast group
        async_to_sync(self.channel_layer.group_add)(broadcast_group_name, self.channel_name)
        async_to_sync(self.channel_layer.group_add)(get_user_group_name(user.id), self.channel_name)
        self.accept()

    def disconnect(self, message):
        """Remove channel from group when user disconnects.
        """
        # Don't do anything, if there is no channels layer.
        if not self.channel_layer:
            logger.error("UpdateConsumer: can't handle WebSockets disconnect, no channels layer")
            return
        user = self.scope.get("user")
        if not user or not user.is_authenticated:
            return
        async_to_sync(self.channel_layer.group_discard)(broadcast_group_name, self.channel_name)
        async_to_sync(self.channel_layer.group_discard)(get_user_group_name(user.id), self.channel_name)

    def receive(self, text_data=None, bytes_data=None):
        """Handle client messages. A "ping" event is answered with a "pong"
        event. Clients send it regularly to keep the connection alive, because
        proxies like Nginx close idle connections (by default after 60s), and
        to notice dead connections.
        """
        # Don't do anything, if there is no channels layer.
        if not self.channel_layer:
            logger.error("UpdateConsumer: can't handle WebSockets message, no channels layer")
            return
        try:
            text_data_json = json.loads(text_data)
        except (TypeError, ValueError):
            logger.warning("UpdateConsumer: ignoring malformed WebSockets message")
            return
        if not isinstance(text_data_json, dict):
            logger.warning("UpdateConsumer: ignoring malformed WebSockets message")
            return
        if text_data_json.get('event') == 'ping':
            self.send(text_data=pong_message)
            return
        if 'message' not in text_data_json:
            logger.warning("UpdateConsumer: ignoring WebSockets message without content")
            return
        user = self.scope["user"]
        message = text_data_json['message']
        logger.info("WebSockets message received: {}".format(message))
        async_to_sync(self.channel_layer.group_send)(
            get_user_group_name(user.id),
            {
                "type": "user.message",
                "data": text_data,
            },
        )

    def user_message(self, event):
        self.send(text_data=event["data"])


def send_to_group(group_name, message) -> None:
    """Send a message to all channels of a channel layer group. This works from
    synchronous code, e.g. views, Celery tasks and management commands.
    """
    layer_settings = getattr(settings, 'CHANNEL_LAYERS', {}).get('default')
    # Without any channel layer, there is no point in trying to send a message.
    if not layer_settings:
        return
    if layer_settings.get('BACKEND') == RABBITMQ_CHANNEL_LAYER:
        # The RabbitMQ channel layer can't be used without a running event
        # loop. Therefore, messages are published directly to its groups
        # exchange.
        publish_message_to_broker(message, group_name,
                layer_settings.get('CONFIG') or {})
    else:
        channel_layer = get_channel_layer()
        if not channel_layer:
            return
        async_to_sync(channel_layer.group_send)(group_name, message)


def msg_user(user_id, event_name, data:str="", data_type:str="text", is_raw_data:bool=False,
        ignore_missing:bool=True) -> None:
    """Send a message to a user. This message will contain a dictionary with the
    field <data_type> with content <data> if raw data is requested, otherwise
    with a dictionary. Its fields are "event" for the <event_name> and "payload"
    for <data>."""
    if is_raw_data:
        payload = data
    else:
        payload = json.dumps({
            "event": event_name,
            "payload": data
        })
    # Broadcast to listening sockets
    try:
        logger.info('sending msg')
        send_to_group(get_user_group_name(user_id), {
            'type': 'user.message',
            'data': payload,
        })
    except KeyError as e:
        if ignore_missing:
            pass
        else:
            raise e


def publish_message_to_broker(message, routing_key, config) -> None:
    """Put a message for a group into the groups exchange of the RabbitMQ
    channel layer, configured by <config>, as suggested here:
    https://github.com/CJWorkbench/channels_rabbitmq/issues/37
    """
    from channels_rabbitmq.util import GroupRecipient, serialize_message

    connection = Connection(config.get('host', RABBITMQ_DEFAULT_HOST),
            ssl=config.get('ssl_context') or False)
    # Declared like the channel layer does it, in case no consumer has done
    # this yet.
    exchange = Exchange(config.get('groups_exchange', RABBITMQ_DEFAULT_GROUPS_EXCHANGE),
            type='direct', durable=False)
    with pools.producers[connection].acquire(block=True) as producer:
        # The channel layer needs to read an __asgi_group__ member.
        # Otherwise it will be ignored by the channels-rabbitmq
        body = serialize_message(GroupRecipient(routing_key), message)

        # `retry=False` because channels has at-most-once delivery semantics.
        # `content_encoding='binary'` because msgpack-ed message will be raw bytes.
        producer.publish(
            body,
            exchange=exchange,
            declare=[exchange],
            content_encoding='binary',
            routing_key=routing_key,
            retry=False,
        )


def msg_all(event_name, data:str="", data_type:str="text", is_raw_data:bool=False,
        ignore_missing:bool=True) -> None:
    """Send a message to a user. This message will contain a dictionary with the
    field <data_type> with content <data> if raw data is requested, otherwise
    with a dictionary. Its fields are "event" for the <event_name> and "payload"
    for <data>."""
    if is_raw_data:
        payload = data
    else:
        payload = json.dumps({
            "event": event_name,
            "payload": data
        })
    # Broadcast to listening sockets
    try:
        logger.info('sending broadcast msg')
        send_to_group(broadcast_group_name, {
            'type': 'user.message',
            'data': payload,
        })
    except KeyError as e:
        if ignore_missing:
            pass
        else:
            raise e
